import asyncio
import json
import logging
from typing import Dict, List, Optional, Set, Tuple
import numpy as np
from db import Database

logger = logging.getLogger("FBA-Backend.Embeddings")


class EmbeddingManager:
    def __init__(self, db_client: Database):
        self.db = db_client
        self.cache: Dict[str, Dict[str, Dict]] = {}
        # Pre-normalized matrix cache: session_id -> (student_ids, normed_matrix (M, D))
        self.matrix_cache: Dict[str, Tuple[List[str], np.ndarray]] = {}
        # Roll-no lookup cache: session_id -> {roll_no: student_id}
        self.roll_index: Dict[str, Dict[str, str]] = {}
        # Fast in-memory set of students already marked in Postgres for this session
        self.marked_cache: Dict[str, Set[str]] = {}

    def _build_session_indexes(self, session_id: str, embeddings: Dict[str, Dict]):
        student_ids: List[str] = []
        vectors: List[np.ndarray] = []
        roll_map: Dict[str, str] = {}

        for sid, data in embeddings.items():
            vec = np.asarray(data["embedding"], dtype=np.float32).flatten()
            norm = float(np.linalg.norm(vec))
            if norm > 0:
                vec = vec / norm
            student_ids.append(sid)
            vectors.append(vec)
            roll_no = data.get("roll_no")
            if roll_no is not None:
                roll_map[str(roll_no).strip()] = sid

        if vectors:
            matrix = np.vstack(vectors).astype(np.float32)
        else:
            matrix = np.empty((0, 512), dtype=np.float32)

        self.matrix_cache[session_id] = (student_ids, matrix)
        self.roll_index[session_id] = roll_map

    async def load_session_embeddings(
        self,
        session_id: str,
        recognizer=None,
        detector=None,
        branch: Optional[str] = None,
        year: Optional[str] = None,
        division: Optional[str] = None,
    ):
        """
        Fast loading of embeddings for a session.
        Only loads pre-computed descriptors from the database and pre-normalizes them.
        """
        logger.info(f"Instantly loading embeddings for session: {session_id}")
        try:
            if not (branch and year and division):
                session = await asyncio.to_thread(
                    self.db.fetch_one,
                    "SELECT branch, year, division FROM sessions WHERE id = %s",
                    (session_id,),
                )
                if not session:
                    logger.error(f"Session {session_id} not found in database.")
                    return None

                branch, year, division = session["branch"], session["year"], session["division"]

            logger.info(f"Session {session_id} details: Branch={branch}, Year={year}, Div={division}")

            students_task = asyncio.to_thread(
                self.db.fetch_all,
                """
                SELECT id, name, roll_no, face_descriptor
                FROM students
                WHERE branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
                """,
                (branch, year, division),
            )
            marked_task = asyncio.to_thread(
                self.db.fetch_all,
                "SELECT student_id FROM attendance_records WHERE session_id = %s",
                (session_id,),
            )

            students, existing_marked = await asyncio.gather(students_task, marked_task)
            self.marked_cache[session_id] = {str(r["student_id"]) for r in existing_marked}

            if not students:
                logger.warning(f"No students found for {branch} {year} {division}")
                self.cache[session_id] = {}
                self._build_session_indexes(session_id, {})
                return {}

            embeddings: Dict[str, Dict] = {}
            for student in students:
                student_id = str(student["id"])
                if student.get("face_descriptor"):
                    try:
                        desc = student["face_descriptor"]
                        if isinstance(desc, str):
                            desc = json.loads(desc)
                        vec = np.asarray(desc, dtype=np.float32).flatten()
                        norm = float(np.linalg.norm(vec))
                        if norm > 0:
                            vec = vec / norm

                        embeddings[student_id] = {
                            "name": student["name"],
                            "roll_no": student.get("roll_no", "N/A"),
                            "embedding": vec.tolist(),
                            "normed_vec": vec,
                        }
                    except Exception as e:
                        logger.warning(f"Malformed descriptor for student {student_id}: {e}")

            self.cache[session_id] = embeddings
            self._build_session_indexes(session_id, embeddings)
            logger.info(f"Loaded & normalized {len(embeddings)} descriptors for session {session_id}")
            return embeddings
        except Exception as e:
            logger.exception(f"Instant load failed for session {session_id}: {e}")
            return None

    def get_session_embeddings(self, session_id: str):
        return self.cache.get(session_id)

    def get_session_matrix(self, session_id: str) -> Optional[Tuple[List[str], np.ndarray]]:
        return self.matrix_cache.get(session_id)

    def get_student_by_roll(self, session_id: str, roll_no: str) -> Optional[Tuple[str, Dict]]:
        roll_map = self.roll_index.get(session_id, {})
        sid = roll_map.get(str(roll_no).strip())
        if not sid:
            return None
        data = self.cache.get(session_id, {}).get(sid)
        return (sid, data) if data else None

    def is_marked(self, session_id: str, student_id: str) -> bool:
        return str(student_id) in self.marked_cache.get(session_id, set())

    def mark_cached(self, session_id: str, student_id: str):
        if session_id not in self.marked_cache:
            self.marked_cache[session_id] = set()
        self.marked_cache[session_id].add(str(student_id))

    def clear_cache(self, session_id: str = None):
        if session_id:
            self.cache.pop(session_id, None)
            self.matrix_cache.pop(session_id, None)
            self.roll_index.pop(session_id, None)
            self.marked_cache.pop(session_id, None)
        else:
            self.cache.clear()
            self.matrix_cache.clear()
            self.roll_index.clear()
            self.marked_cache.clear()
