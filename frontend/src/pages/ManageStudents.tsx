import { useEffect, useState, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, getStoredUser, getToken } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Loader2,
  Users,
  UserPlus,
  Camera,
  Search,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Upload,
  ArrowLeft,
  RefreshCw,
  SlidersHorizontal,
  GraduationCap,
  BookOpen,
  Pencil,
  Check,
  ArrowRight,
  ShieldCheck,
  FileSpreadsheet,
  Plus,
} from "lucide-react";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { API_URL } from "@/config";

export interface StudentRecord {
  id: string;
  name: string;
  roll_no: string;
  branch: string;
  year: string;
  division: string;
  batch?: string;
  has_face_enrolled: boolean;
  created_at?: string;
}

export interface SubjectRecord {
  code: string;
  name: string;
  branch: string;
  year: string;
  semester: string;
}

const BRANCHES = ["All", "COMPS", "IT", "EXTC", "AIDS"];
const YEARS = ["All", "FE", "SE", "TE", "BE"];
const DIVISIONS = ["All", "A", "B", "C"];

export default function ManageStudents() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Active top tab
  const [activeTab, setActiveTab] = useState<"students" | "promotion" | "subjects">("students");

  // Core student data
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filter state for Tab 1
  const [selectedBranch, setSelectedBranch] = useState("All");
  const [selectedYear, setSelectedYear] = useState("All");
  const [selectedDivision, setSelectedDivision] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");

  // Add Student modal state
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formName, setFormName] = useState("");
  const [formRoll, setFormRoll] = useState("");
  const [formBranch, setFormBranch] = useState("COMPS");
  const [formYear, setFormYear] = useState("BE");
  const [formDivision, setFormDivision] = useState("A");
  const [formBatch, setFormBatch] = useState("");

  // Edit Student modal state
  const [studentToEdit, setStudentToEdit] = useState<StudentRecord | null>(null);
  const [editName, setEditName] = useState("");
  const [editRoll, setEditRoll] = useState("");
  const [editBranch, setEditBranch] = useState("COMPS");
  const [editYear, setEditYear] = useState("BE");
  const [editDivision, setEditDivision] = useState("A");
  const [editBatch, setEditBatch] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Photo upload modal state
  const [activeStudentForPhoto, setActiveStudentForPhoto] = useState<StudentRecord | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Delete student modal state
  const [studentToDelete, setStudentToDelete] = useState<StudentRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Class Promotion state
  const [promoteFromYear, setPromoteFromYear] = useState("TE");
  const [promoteToYear, setPromoteToYear] = useState("BE");
  const [promoteBranch, setPromoteBranch] = useState("All");
  const [promoteDivision, setPromoteDivision] = useState("All");
  const [isPromoting, setIsPromoting] = useState(false);
  const [isConfirmPromoteOpen, setIsConfirmPromoteOpen] = useState(false);

  // Roll Number Reassignment state
  const [rollFilterYear, setRollFilterYear] = useState("BE");
  const [rollFilterDivision, setRollFilterDivision] = useState("All");
  const [pendingRolls, setPendingRolls] = useState<Record<string, string>>({});
  const [isSavingRolls, setIsSavingRolls] = useState(false);

  // Subjects state
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [subjectYearFilter, setSubjectYearFilter] = useState("BE");
  const [isAddSubjectOpen, setIsAddSubjectOpen] = useState(false);
  const [subCode, setSubCode] = useState("");
  const [subName, setSubName] = useState("");
  const [subBranch, setSubBranch] = useState("COMPS");
  const [subYear, setSubYear] = useState("BE");
  const [subSemester, setSubSemester] = useState("8");
  const [isSubmittingSubject, setIsSubmittingSubject] = useState(false);
  const [subjectToDelete, setSubjectToDelete] = useState<SubjectRecord | null>(null);

  useEffect(() => {
    const user = getStoredUser();
    if (!user) {
      navigate("/login");
      return;
    }
    fetchStudents();
    fetchSubjects();
  }, [navigate]);

  const fetchStudents = async () => {
    try {
      setRefreshing(true);
      const params = new URLSearchParams();
      if (selectedBranch !== "All") params.set("branch", selectedBranch);
      if (selectedYear !== "All") params.set("year", selectedYear);
      if (selectedDivision !== "All") params.set("division", selectedDivision);
      if (searchQuery.trim()) params.set("search", searchQuery.trim());

      const data = await apiFetch(`/students?${params.toString()}`);
      setStudents(data.students || []);
    } catch (error) {
      console.error("Error loading students:", error);
      toast.error("Failed to load students directory");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const fetchSubjects = async () => {
    try {
      setLoadingSubjects(true);
      const data = await apiFetch("/subjects");
      setSubjects(data.subjects || []);
    } catch (error) {
      console.error("Error loading subjects:", error);
    } finally {
      setLoadingSubjects(false);
    }
  };

  // Re-fetch students when filter changes
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchStudents();
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedBranch, selectedYear, selectedDivision, searchQuery]);

  // Summary counts
  const stats = useMemo(() => {
    const total = students.length;
    const enrolled = students.filter((s) => s.has_face_enrolled).length;
    const missing = total - enrolled;
    return { total, enrolled, missing };
  }, [students]);

  // Count candidates for promotion
  const promotionCandidatesCount = useMemo(() => {
    return students.filter((s) => {
      const matchYear = s.year.toUpperCase() === promoteFromYear.toUpperCase();
      const matchBranch = promoteBranch === "All" || s.branch.toUpperCase() === promoteBranch.toUpperCase();
      const matchDiv = promoteDivision === "All" || s.division.toUpperCase() === promoteDivision.toUpperCase();
      return matchYear && matchBranch && matchDiv;
    }).length;
  }, [students, promoteFromYear, promoteBranch, promoteDivision]);

  // Students available for roll reassignment
  const rollEditorStudents = useMemo(() => {
    return students.filter((s) => {
      const matchYear = rollFilterYear === "All" || s.year.toUpperCase() === rollFilterYear.toUpperCase();
      const matchDiv = rollFilterDivision === "All" || s.division.toUpperCase() === rollFilterDivision.toUpperCase();
      return matchYear && matchDiv;
    });
  }, [students, rollFilterYear, rollFilterDivision]);

  // Handle Add Student
  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formRoll.trim()) {
      toast.error("Please enter student name and roll number");
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await apiFetch("/students", {
        method: "POST",
        body: JSON.stringify({
          name: formName.trim(),
          roll_no: formRoll.trim(),
          branch: formBranch,
          year: formYear,
          division: formDivision,
          batch: formBatch.trim() || undefined,
        }),
      });

      if (res.student) {
        toast.success(`Student ${res.student.name} added successfully!`);
        setStudents((prev) => [res.student, ...prev]);
        setIsAddOpen(false);
        setFormName("");
        setFormRoll("");
        setFormBatch("");
      }
    } catch (err: any) {
      console.error("Add student error:", err);
      toast.error(err.message || "Failed to add student");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Open Edit Modal
  const handleOpenEdit = (student: StudentRecord) => {
    setStudentToEdit(student);
    setEditName(student.name);
    setEditRoll(student.roll_no);
    setEditBranch(student.branch || "COMPS");
    setEditYear(student.year || "BE");
    setEditDivision(student.division || "A");
    setEditBatch(student.batch || "");
  };

  // Save Edit Student
  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentToEdit) return;
    if (!editName.trim() || !editRoll.trim()) {
      toast.error("Name and Roll Number cannot be empty");
      return;
    }

    try {
      setIsSavingEdit(true);
      const res = await apiFetch(`/students/${studentToEdit.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: editName.trim(),
          roll_no: editRoll.trim(),
          branch: editBranch,
          year: editYear,
          division: editDivision,
          batch: editBatch.trim() || undefined,
        }),
      });

      if (res.student) {
        toast.success(`Updated ${res.student.name} (Roll: ${res.student.roll_no})`);
        setStudents((prev) =>
          prev.map((s) => (s.id === studentToEdit.id ? { ...s, ...res.student } : s))
        );
        setStudentToEdit(null);
      }
    } catch (err: any) {
      console.error("Edit student error:", err);
      toast.error(err.message || "Failed to update student details");
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Photo selection
  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      toast.error("Please select a valid image file (JPG, PNG, or WebP)");
      return;
    }

    setPhotoFile(file);
    const url = URL.createObjectURL(file);
    setPhotoPreview(url);
  };

  // Upload photo & generate ArcFace embedding
  const handleUploadPhoto = async () => {
    if (!activeStudentForPhoto || !photoFile) {
      toast.error("Please select a photo first");
      return;
    }

    try {
      setIsUploadingPhoto(true);
      const formData = new FormData();
      formData.append("file", photoFile);

      const token = getToken() || "";
      const response = await fetch(`${API_URL}/students/${activeStudentForPhoto.id}/photo`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || "Failed to process face photo");
      }

      toast.success(data.message || "Face enrolled successfully!", {
        icon: <CheckCircle2 className="w-5 h-5 text-green-500" />,
      });

      setStudents((prev) =>
        prev.map((s) => (s.id === activeStudentForPhoto.id ? { ...s, has_face_enrolled: true } : s))
      );

      setActiveStudentForPhoto(null);
      setPhotoFile(null);
      setPhotoPreview(null);
    } catch (err: any) {
      console.error("Photo upload error:", err);
      toast.error(err.message || "Error generating face embedding");
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  // Delete student
  const handleDeleteStudent = async () => {
    if (!studentToDelete) return;

    try {
      setIsDeleting(true);
      await apiFetch(`/students/${studentToDelete.id}`, { method: "DELETE" });
      toast.success(`Student ${studentToDelete.name} deleted`);
      setStudents((prev) => prev.filter((s) => s.id !== studentToDelete.id));
      setStudentToDelete(null);
    } catch (err: any) {
      console.error("Delete student error:", err);
      toast.error(err.message || "Failed to delete student");
    } finally {
      setIsDeleting(false);
    }
  };

  // Class Promotion action
  const handleExecutePromotion = async () => {
    try {
      setIsPromoting(true);
      const res = await apiFetch("/students/promote", {
        method: "POST",
        body: JSON.stringify({
          from_year: promoteFromYear,
          to_year: promoteToYear,
          branch: promoteBranch !== "All" ? promoteBranch : undefined,
          division: promoteDivision !== "All" ? promoteDivision : undefined,
        }),
      });

      if (res.success) {
        toast.success(res.message || `Promoted students to ${promoteToYear}!`, {
          icon: <ShieldCheck className="w-5 h-5 text-green-500" />,
        });
        setIsConfirmPromoteOpen(false);
        await fetchStudents();
        // Switch roll editor year to newly promoted year
        setRollFilterYear(promoteToYear);
      }
    } catch (err: any) {
      console.error("Promotion error:", err);
      toast.error(err.message || "Failed to promote class");
    } finally {
      setIsPromoting(false);
    }
  };

  // Roll editor changes
  const handleRollChange = (studentId: string, value: string) => {
    setPendingRolls((prev) => ({
      ...prev,
      [studentId]: value,
    }));
  };

  // Save single student roll
  const handleSaveSingleRoll = async (student: StudentRecord) => {
    const newRoll = pendingRolls[student.id];
    if (!newRoll || !newRoll.trim()) {
      toast.error("Please enter a new roll number");
      return;
    }

    try {
      const res = await apiFetch(`/students/${student.id}`, {
        method: "PUT",
        body: JSON.stringify({ roll_no: newRoll.trim() }),
      });
      if (res.student) {
        toast.success(`Updated ${student.name} to Roll #${res.student.roll_no}`);
        setStudents((prev) =>
          prev.map((s) => (s.id === student.id ? { ...s, roll_no: res.student.roll_no } : s))
        );
        setPendingRolls((prev) => {
          const updated = { ...prev };
          delete updated[student.id];
          return updated;
        });
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to update roll number");
    }
  };

  // Save all modified rolls in bulk
  const handleSaveAllRolls = async () => {
    const entries = Object.entries(pendingRolls).filter(([_, val]) => val && val.trim());
    if (entries.length === 0) {
      toast.error("No roll number changes to save");
      return;
    }

    try {
      setIsSavingRolls(true);
      const updates = entries.map(([student_id, new_roll_no]) => ({
        student_id,
        new_roll_no: new_roll_no.trim(),
      }));

      const res = await apiFetch("/students/bulk-roll-update", {
        method: "POST",
        body: JSON.stringify({ updates }),
      });

      if (res.success) {
        toast.success(`Saved roll numbers for ${res.updated_count} students!`);
        setPendingRolls({});
        await fetchStudents();
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to save roll updates");
    } finally {
      setIsSavingRolls(false);
    }
  };

  // Add subject
  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subCode.trim() || !subName.trim()) {
      toast.error("Subject code and name are required");
      return;
    }

    try {
      setIsSubmittingSubject(true);
      const res = await apiFetch("/subjects", {
        method: "POST",
        body: JSON.stringify({
          code: subCode.trim().toUpperCase(),
          name: subName.trim(),
          branch: subBranch,
          year: subYear,
          semester: subSemester,
        }),
      });

      if (res.subject) {
        toast.success(`Subject ${res.subject.code} added to curriculum!`);
        setIsAddSubjectOpen(false);
        setSubCode("");
        setSubName("");
        await fetchSubjects();
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to save subject");
    } finally {
      setIsSubmittingSubject(false);
    }
  };

  // Delete subject
  const handleDeleteSubject = async () => {
    if (!subjectToDelete) return;
    try {
      await apiFetch(`/subjects/${subjectToDelete.code}`, { method: "DELETE" });
      toast.success(`Subject ${subjectToDelete.code} removed`);
      setSubjects((prev) => prev.filter((s) => s.code !== subjectToDelete.code));
      setSubjectToDelete(null);
    } catch (err: any) {
      toast.error(err.message || "Failed to delete subject");
    }
  };

  // Categorized subjects for BE Sem 8
  const beSem8Subjects = useMemo(() => {
    const list = subjects.filter((s) => s.year === "BE" || s.semester === "8");
    const core = list.filter((s) => ["CSC801", "CSL801", "CSP801"].includes(s.code));
    const elective5 = list.filter((s) => ["CSDC8011", "CSDL8011"].includes(s.code));
    const elective6 = list.filter((s) => ["CSDC8023", "CSDL8023"].includes(s.code));
    const institute = list.filter((s) => ["ILO8021"].includes(s.code));
    const others = list.filter(
      (s) =>
        !["CSC801", "CSL801", "CSP801", "CSDC8011", "CSDL8011", "CSDC8023", "CSDL8023", "ILO8021"].includes(s.code)
    );
    return { core, elective5, elective6, institute, others };
  }, [subjects]);

  return (
    <div className="min-h-screen bg-background text-foreground pb-28 md:pb-16">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-40 bg-background border-b border-border safe-top">
        <div className="max-w-5xl mx-auto flex items-center justify-between h-14 px-4">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => navigate("/teacher/dashboard")}
              className="h-9 w-9 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-bold font-poppins leading-none">
                  Management Hub
                </h1>
                <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-border bg-card">
                  DB Portal
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5">Students, Promotion & Curriculum</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                fetchStudents();
                fetchSubjects();
              }}
              disabled={refreshing}
              className="h-9 text-xs border-border bg-card"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${refreshing ? "animate-spin" : ""}`} />
              Sync
            </Button>
            {activeTab === "students" && (
              <Button
                size="sm"
                onClick={() => setIsAddOpen(true)}
                className="h-9 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <UserPlus className="w-3.5 h-3.5 mr-1.5" />
                Add Student
              </Button>
            )}
            {activeTab === "subjects" && (
              <Button
                size="sm"
                onClick={() => setIsAddSubjectOpen(true)}
                className="h-9 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="w-3.5 h-3.5 mr-1.5" />
                Add Subject
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 py-4 space-y-4">
        {/* Navigation Tabs (Strictly Zero Gradients) */}
        <div className="grid grid-cols-3 gap-1 bg-card border border-border p-1 rounded-xl">
          <button
            onClick={() => setActiveTab("students")}
            className={`py-2 px-2 sm:px-3 text-xs sm:text-sm font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === "students"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            <Users className="w-4 h-4 shrink-0" />
            <span className="truncate">Students & Faces</span>
          </button>
          <button
            onClick={() => setActiveTab("promotion")}
            className={`py-2 px-2 sm:px-3 text-xs sm:text-sm font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === "promotion"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            <GraduationCap className="w-4 h-4 shrink-0" />
            <span className="truncate">Promotion & Rolls</span>
          </button>
          <button
            onClick={() => setActiveTab("subjects")}
            className={`py-2 px-2 sm:px-3 text-xs sm:text-sm font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === "subjects"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            <BookOpen className="w-4 h-4 shrink-0" />
            <span className="truncate">Curriculum (BE Sem 8)</span>
          </button>
        </div>

        {/* ========================================================= */}
        {/* TAB 1: STUDENTS & FACES                                    */}
        {/* ========================================================= */}
        {activeTab === "students" && (
          <div className="space-y-4">
            {/* Stats Overview */}
            <div className="grid grid-cols-3 gap-2.5">
              <Card className="bg-card border-border">
                <CardHeader className="p-3 pb-1">
                  <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                    <Users className="w-3.5 h-3.5 text-primary" />
                    Total In View
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 pt-0">
                  <div className="text-xl sm:text-2xl font-bold">{stats.total}</div>
                </CardContent>
              </Card>

              <Card className="bg-card border-border">
                <CardHeader className="p-3 pb-1">
                  <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />
                    Faces Enrolled
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 pt-0">
                  <div className="text-xl sm:text-2xl font-bold text-green-500">{stats.enrolled}</div>
                </CardContent>
              </Card>

              <Card className="bg-card border-border">
                <CardHeader className="p-3 pb-1">
                  <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                    Pending Photo
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 pt-0">
                  <div className="text-xl sm:text-2xl font-bold text-amber-500">{stats.missing}</div>
                </CardContent>
              </Card>
            </div>

            {/* Filter & Search Bar */}
            <Card className="bg-card border-border">
              <CardContent className="p-3 space-y-3">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by student name or roll number..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9 h-10 bg-background border-border text-sm"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Branch</Label>
                    <Select value={selectedBranch} onValueChange={setSelectedBranch}>
                      <SelectTrigger className="h-9 bg-background border-border text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BRANCHES.map((b) => (
                          <SelectItem key={b} value={b} className="text-xs">
                            {b}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Year</Label>
                    <Select value={selectedYear} onValueChange={setSelectedYear}>
                      <SelectTrigger className="h-9 bg-background border-border text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.map((y) => (
                          <SelectItem key={y} value={y} className="text-xs">
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Division</Label>
                    <Select value={selectedDivision} onValueChange={setSelectedDivision}>
                      <SelectTrigger className="h-9 bg-background border-border text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DIVISIONS.map((d) => (
                          <SelectItem key={d} value={d} className="text-xs">
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Student Directory List */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2 border-b border-border flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-sm font-semibold">Student Records</CardTitle>
                  <CardDescription className="text-xs">
                    Teacher directory with ArcFace 512-d biometric enrollment
                  </CardDescription>
                </div>
                <Badge variant="outline" className="text-xs border-border bg-background">
                  {students.length} found
                </Badge>
              </CardHeader>
              <CardContent className="p-0">
                {loading ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                    <p className="text-xs text-muted-foreground">Loading student database...</p>
                  </div>
                ) : students.length === 0 ? (
                  <div className="py-12 text-center space-y-2">
                    <Users className="w-8 h-8 mx-auto text-muted-foreground opacity-50" />
                    <p className="text-sm font-medium">No students found</p>
                    <p className="text-xs text-muted-foreground">
                      Try adjusting filters or tap "Add Student" to create a record.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {students.map((student) => (
                      <div
                        key={student.id}
                        className="p-3.5 flex items-center justify-between gap-3 hover:bg-accent/20 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm truncate">{student.name}</span>
                            <Badge
                              variant="outline"
                              className="text-[11px] font-mono px-1.5 py-0 border-border bg-background"
                            >
                              #{student.roll_no}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1">
                            <span>
                              {student.branch} • {student.year} • Div {student.division}
                            </span>
                            {student.batch && <span>• Batch {student.batch}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {student.has_face_enrolled ? (
                            <Badge className="bg-green-500/15 text-green-400 border border-green-500/30 text-[10px] px-2 py-0.5 font-medium flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" />
                              <span className="hidden sm:inline">Enrolled</span>
                            </Badge>
                          ) : (
                            <Badge className="bg-red-500/15 text-red-400 border border-red-500/30 text-[10px] px-2 py-0.5 font-medium flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" />
                              <span className="hidden sm:inline">No Face</span>
                            </Badge>
                          )}

                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setActiveStudentForPhoto(student);
                              setPhotoFile(null);
                              setPhotoPreview(null);
                            }}
                            className="h-8 px-2.5 text-xs border-border bg-background hover:bg-accent"
                          >
                            <Camera className="w-3.5 h-3.5 sm:mr-1 text-primary" />
                            <span className="hidden sm:inline">
                              {student.has_face_enrolled ? "Update Face" : "Enroll Face"}
                            </span>
                          </Button>

                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenEdit(student)}
                            className="h-8 w-8 text-muted-foreground hover:text-foreground"
                            title="Edit details"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>

                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setStudentToDelete(student)}
                            className="h-8 w-8 text-muted-foreground hover:text-red-400"
                            title="Delete student"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 2: PROMOTION & ROLL REASSIGNMENT                      */}
        {/* ========================================================= */}
        {activeTab === "promotion" && (
          <div className="space-y-4">
            {/* Class Promotion Card */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-lg bg-primary/10 text-primary">
                    <GraduationCap className="w-5 h-5" />
                  </div>
                  <div>
                    <CardTitle className="text-base font-semibold">1-Tap Class Promotion</CardTitle>
                    <CardDescription className="text-xs">
                      Promote class students from TE to BE with 100% biometric vector preservation
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4 space-y-4">
                {/* Safeguard Notice */}
                <div className="p-3 rounded-lg bg-background border border-border text-xs space-y-1">
                  <div className="font-semibold text-foreground flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-green-500" />
                    Biometrics & Face Descriptors 100% Preserved
                  </div>
                  <p className="text-muted-foreground leading-relaxed">
                    Promotion updates the academic year in PostgreSQL. All 512-dimensional facial recognition
                    embeddings and past session attendance records are fully preserved. Students do NOT need to
                    re-enroll their photos.
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">From Year</Label>
                    <Select value={promoteFromYear} onValueChange={setPromoteFromYear}>
                      <SelectTrigger className="h-10 bg-background border-border text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.filter((y) => y !== "All").map((y) => (
                          <SelectItem key={y} value={y}>
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">To Year</Label>
                    <Select value={promoteToYear} onValueChange={setPromoteToYear}>
                      <SelectTrigger className="h-10 bg-background border-border text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.filter((y) => y !== "All").map((y) => (
                          <SelectItem key={y} value={y}>
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Branch</Label>
                    <Select value={promoteBranch} onValueChange={setPromoteBranch}>
                      <SelectTrigger className="h-10 bg-background border-border text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BRANCHES.map((b) => (
                          <SelectItem key={b} value={b}>
                            {b}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Division</Label>
                    <Select value={promoteDivision} onValueChange={setPromoteDivision}>
                      <SelectTrigger className="h-10 bg-background border-border text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DIVISIONS.map((d) => (
                          <SelectItem key={d} value={d}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-border">
                  <div className="text-xs text-muted-foreground">
                    Matching students to promote:{" "}
                    <span className="font-bold text-foreground">{promotionCandidatesCount}</span>
                  </div>

                  <Button
                    onClick={() => setIsConfirmPromoteOpen(true)}
                    disabled={promotionCandidatesCount === 0 || isPromoting}
                    className="w-full sm:w-auto h-10 px-5 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {isPromoting ? (
                      <Loader2 className="w-4 h-4 animate-spin mr-2" />
                    ) : (
                      <ArrowRight className="w-4 h-4 mr-2" />
                    )}
                    Promote {promotionCandidatesCount} Student(s) to {promoteToYear}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Interactive Roll Number Reassignment Card */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="p-2 rounded-lg bg-primary/10 text-primary">
                      <FileSpreadsheet className="w-5 h-5" />
                    </div>
                    <div>
                      <CardTitle className="text-base font-semibold">Roll Sheet Editor</CardTitle>
                      <CardDescription className="text-xs">
                        Enter updated roll numbers for promoted BE students
                      </CardDescription>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={handleSaveAllRolls}
                      disabled={isSavingRolls || Object.keys(pendingRolls).length === 0}
                      className="h-9 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
                    >
                      {isSavingRolls ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                      ) : (
                        <Check className="w-3.5 h-3.5 mr-1.5" />
                      )}
                      Save All Changes ({Object.keys(pendingRolls).length})
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                {/* Roll Filter Bar */}
                <div className="grid grid-cols-2 gap-2 pb-2 border-b border-border">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Class Year</Label>
                    <Select value={rollFilterYear} onValueChange={setRollFilterYear}>
                      <SelectTrigger className="h-9 bg-background border-border text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.map((y) => (
                          <SelectItem key={y} value={y} className="text-xs">
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Division</Label>
                    <Select value={rollFilterDivision} onValueChange={setRollFilterDivision}>
                      <SelectTrigger className="h-9 bg-background border-border text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DIVISIONS.map((d) => (
                          <SelectItem key={d} value={d} className="text-xs">
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Roll Assignment Table */}
                {rollEditorStudents.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    No students found for Year {rollFilterYear} Div {rollFilterDivision}. Promote TE students above or
                    change filters.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                    {rollEditorStudents.map((s) => {
                      const hasPending = pendingRolls[s.id] !== undefined;
                      return (
                        <div
                          key={s.id}
                          className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-background border border-border"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-xs sm:text-sm truncate">{s.name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              Current Roll: <span className="font-mono text-foreground font-medium">#{s.roll_no}</span>{" "}
                              • {s.branch} {s.year} Div {s.division}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <Input
                              type="text"
                              placeholder={`New roll...`}
                              defaultValue={pendingRolls[s.id] || ""}
                              onChange={(e) => handleRollChange(s.id, e.target.value)}
                              className={`h-8 w-24 sm:w-28 text-xs font-mono bg-card border-border ${
                                hasPending ? "border-primary ring-1 ring-primary/40" : ""
                              }`}
                            />
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleSaveSingleRoll(s)}
                              disabled={!pendingRolls[s.id]}
                              className="h-8 px-2.5 text-xs border-border bg-card hover:bg-accent"
                            >
                              Save
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 3: SUBJECTS & CURRICULUM (BE SEM 8)                   */}
        {/* ========================================================= */}
        {activeTab === "subjects" && (
          <div className="space-y-4">
            {/* Header info */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2">
                <div className="flex items-center gap-2">
                  <div className="p-2 rounded-lg bg-primary/10 text-primary">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <div>
                    <CardTitle className="text-base font-semibold">
                      Curriculum & Subjects Catalog
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Official Mumbai University BE Semester 8 subjects with session duration logic
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Laboratory courses (CSL / CSDL) automatically default to 2-hour session windows, while core
                  theory subjects run for 1 hour. All subjects are immediately selectable in New Attendance.
                </p>
              </CardContent>
            </Card>

            {/* Core Subject, Labs & Project */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2 border-b border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-primary text-primary-foreground text-[10px] px-2 py-0.5">
                      Core & Labs
                    </Badge>
                    <CardTitle className="text-sm font-semibold">
                      Core Subject, Labs & Project
                    </CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground">Semester 8</span>
                </div>
              </CardHeader>
              <CardContent className="p-0 divide-y divide-border">
                {beSem8Subjects.core.map((sub) => (
                  <div key={sub.code} className="p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs sm:text-sm text-primary">
                          {sub.code}
                        </span>
                        <span className="font-medium text-xs sm:text-sm">{sub.name}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {sub.branch} • {sub.year} • {sub.code.startsWith("CSL") ? "2-Hour Lab" : "Lecture / Project"}
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] border-border bg-background">
                      Mandatory
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Department Level Optional Course 5 & Lab 5 */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2 border-b border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] px-2 py-0.5 border-border bg-background">
                      Elective 5
                    </Badge>
                    <CardTitle className="text-sm font-semibold">
                      Dept Level Optional Course 5 & Lab 5
                    </CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground">Choose one pair</span>
                </div>
              </CardHeader>
              <CardContent className="p-0 divide-y divide-border">
                {beSem8Subjects.elective5.map((sub) => (
                  <div key={sub.code} className="p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs sm:text-sm text-primary">
                          {sub.code}
                        </span>
                        <span className="font-medium text-xs sm:text-sm">{sub.name}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {sub.branch} • {sub.year} • {sub.code.startsWith("CSDL") ? "2-Hour Lab" : "Theory Elective"}
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] border-border bg-background">
                      Deep Learning
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Department Level Optional Course 6 & Lab 6 */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2 border-b border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] px-2 py-0.5 border-border bg-background">
                      Elective 6
                    </Badge>
                    <CardTitle className="text-sm font-semibold">
                      Dept Level Optional Course 6 & Lab 6
                    </CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground">Choose one pair</span>
                </div>
              </CardHeader>
              <CardContent className="p-0 divide-y divide-border">
                {beSem8Subjects.elective6.map((sub) => (
                  <div key={sub.code} className="p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs sm:text-sm text-primary">
                          {sub.code}
                        </span>
                        <span className="font-medium text-xs sm:text-sm">{sub.name}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {sub.branch} • {sub.year} • {sub.code.startsWith("CSDL") ? "2-Hour Lab" : "Theory Elective"}
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] border-border bg-background">
                      Social Media Analytics
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Institute Level Optional Course II */}
            <Card className="bg-card border-border">
              <CardHeader className="p-4 pb-2 border-b border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] px-2 py-0.5 border-border bg-background">
                      Institute Elective
                    </Badge>
                    <CardTitle className="text-sm font-semibold">
                      Institute Level Optional Course II
                    </CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground">Choose one</span>
                </div>
              </CardHeader>
              <CardContent className="p-0 divide-y divide-border">
                {beSem8Subjects.institute.map((sub) => (
                  <div key={sub.code} className="p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs sm:text-sm text-primary">
                          {sub.code}
                        </span>
                        <span className="font-medium text-xs sm:text-sm">{sub.name}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {sub.branch} • {sub.year} • College-wide Open Elective
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] border-border bg-background">
                      Project Management
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Other / Custom Subjects */}
            {beSem8Subjects.others.length > 0 && (
              <Card className="bg-card border-border">
                <CardHeader className="p-4 pb-2 border-b border-border">
                  <CardTitle className="text-sm font-semibold">Additional Courses</CardTitle>
                </CardHeader>
                <CardContent className="p-0 divide-y divide-border">
                  {beSem8Subjects.others.map((sub) => (
                    <div key={sub.code} className="p-3.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-xs sm:text-sm text-primary">
                            {sub.code}
                          </span>
                          <span className="font-medium text-xs sm:text-sm">{sub.name}</span>
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {sub.branch} • {sub.year} • Sem {sub.semester}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setSubjectToDelete(sub)}
                        className="h-8 w-8 text-muted-foreground hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </div>
        )}
      </main>

      {/* ========================================================= */}
      {/* MODAL 1: ADD STUDENT                                      */}
      {/* ========================================================= */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Add New Student</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Register a student in the institutional database. Photo can be enrolled right after.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddStudent} className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Full Name</Label>
              <Input
                placeholder="e.g. John Doe"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Roll Number</Label>
              <Input
                placeholder="e.g. 14"
                value={formRoll}
                onChange={(e) => setFormRoll(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Branch</Label>
                <Select value={formBranch} onValueChange={setFormBranch}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BRANCHES.filter((b) => b !== "All").map((b) => (
                      <SelectItem key={b} value={b} className="text-xs">
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Year</Label>
                <Select value={formYear} onValueChange={setFormYear}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {YEARS.filter((y) => y !== "All").map((y) => (
                      <SelectItem key={y} value={y} className="text-xs">
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Division</Label>
                <Select value={formDivision} onValueChange={setFormDivision}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DIVISIONS.filter((d) => d !== "All").map((d) => (
                      <SelectItem key={d} value={d} className="text-xs">
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Batch (Optional)</Label>
              <Input
                placeholder="e.g. B1, B2"
                value={formBatch}
                onChange={(e) => setFormBatch(e.target.value)}
                className="h-10 bg-background border-border text-sm"
              />
            </div>

            <DialogFooter className="pt-3 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAddOpen(false)}
                className="h-10 text-xs border-border"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                className="h-10 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Save Student
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 2: EDIT STUDENT DETAILS                             */}
      {/* ========================================================= */}
      <Dialog open={!!studentToEdit} onOpenChange={(open) => !open && setStudentToEdit(null)}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Edit Student Details</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Modify roll number or class. Biometric face descriptors remain intact.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveEdit} className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Full Name</Label>
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Roll Number</Label>
              <Input
                value={editRoll}
                onChange={(e) => setEditRoll(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Branch</Label>
                <Select value={editBranch} onValueChange={setEditBranch}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BRANCHES.filter((b) => b !== "All").map((b) => (
                      <SelectItem key={b} value={b} className="text-xs">
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Year</Label>
                <Select value={editYear} onValueChange={setEditYear}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {YEARS.filter((y) => y !== "All").map((y) => (
                      <SelectItem key={y} value={y} className="text-xs">
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Division</Label>
                <Select value={editDivision} onValueChange={setEditDivision}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DIVISIONS.filter((d) => d !== "All").map((d) => (
                      <SelectItem key={d} value={d} className="text-xs">
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Batch</Label>
              <Input
                value={editBatch}
                onChange={(e) => setEditBatch(e.target.value)}
                placeholder="e.g. B1"
                className="h-10 bg-background border-border text-sm"
              />
            </div>

            <DialogFooter className="pt-3 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStudentToEdit(null)}
                className="h-10 text-xs border-border"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSavingEdit}
                className="h-10 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isSavingEdit ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Save Details
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 3: ENROLL FACE PHOTO (ARCFACE 512-D)                */}
      {/* ========================================================= */}
      <Dialog
        open={!!activeStudentForPhoto}
        onOpenChange={(open) => {
          if (!open) {
            setActiveStudentForPhoto(null);
            setPhotoFile(null);
            setPhotoPreview(null);
          }
        }}
      >
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              Enroll Student Face
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {activeStudentForPhoto
                ? `Enrolling face descriptor for ${activeStudentForPhoto.name} (Roll: ${activeStudentForPhoto.roll_no})`
                : "Upload a portrait photo to extract 512-d ArcFace facial embeddings."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 pt-2">
            <input
              type="file"
              ref={fileInputRef}
              accept="image/*"
              onChange={handlePhotoSelect}
              className="hidden"
            />

            {photoPreview ? (
              <div className="space-y-3">
                <div className="relative w-full h-56 rounded-xl overflow-hidden bg-background border border-border flex items-center justify-center">
                  <img
                    src={photoPreview}
                    alt="Student Preview"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate max-w-[200px]">{photoFile?.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-7 text-xs text-primary hover:text-primary/80"
                  >
                    Change Photo
                  </Button>
                </div>
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-52 rounded-xl border-2 border-dashed border-border hover:border-primary/50 bg-background flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors p-4 text-center"
              >
                <div className="p-3 rounded-full bg-primary/10 text-primary">
                  <Upload className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-sm font-semibold">Click to choose portrait photo</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Clear lighting, neutral expression, single front face
                  </p>
                </div>
              </div>
            )}

            <div className="p-3 rounded-lg bg-background border border-border text-xs space-y-1">
              <p className="font-semibold text-foreground">Biometric Enrollment Quality</p>
              <p className="text-muted-foreground">
                The backend extracts an ArcFace 512-d vector with test-time augmentation (TTA) and stores
                it directly into PostgreSQL. No external cloud credentials are required.
              </p>
            </div>
          </div>

          <DialogFooter className="pt-3 gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setActiveStudentForPhoto(null);
                setPhotoFile(null);
                setPhotoPreview(null);
              }}
              className="h-10 text-xs border-border"
            >
              Cancel
            </Button>
            <Button
              onClick={handleUploadPhoto}
              disabled={!photoFile || isUploadingPhoto}
              className="h-10 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isUploadingPhoto ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
                  Generating ArcFace Vector...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4 mr-1.5" />
                  Save Biometric Face
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 4: CONFIRM PROMOTION                                */}
      {/* ========================================================= */}
      <Dialog open={isConfirmPromoteOpen} onOpenChange={setIsConfirmPromoteOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Confirm Class Promotion</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Are you sure you want to promote {promotionCandidatesCount} student(s) from{" "}
              <span className="font-bold text-foreground">{promoteFromYear}</span> to{" "}
              <span className="font-bold text-foreground">{promoteToYear}</span>?
            </DialogDescription>
          </DialogHeader>

          <div className="p-3 rounded-lg bg-background border border-border text-xs text-muted-foreground space-y-1">
            <p className="font-semibold text-foreground">Safe Operation</p>
            <p>
              • All facial embeddings (face_descriptor) remain unchanged in PostgreSQL.
              <br />
              • Attendance records remain intact.
              <br />
              • Students can immediately be selected for BE Semester 8 attendance sessions.
            </p>
          </div>

          <DialogFooter className="pt-2 gap-2">
            <Button
              variant="outline"
              onClick={() => setIsConfirmPromoteOpen(false)}
              className="h-10 text-xs border-border"
            >
              Cancel
            </Button>
            <Button
              onClick={handleExecutePromotion}
              disabled={isPromoting}
              className="h-10 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isPromoting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Confirm Promotion
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 5: DELETE STUDENT                                   */}
      {/* ========================================================= */}
      <Dialog open={!!studentToDelete} onOpenChange={(open) => !open && setStudentToDelete(null)}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Delete Student</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Are you sure you want to delete {studentToDelete?.name} (Roll: {studentToDelete?.roll_no})?
              This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-2 gap-2">
            <Button
              variant="outline"
              onClick={() => setStudentToDelete(null)}
              className="h-10 text-xs border-border"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteStudent}
              disabled={isDeleting}
              className="h-10 text-xs font-semibold"
            >
              {isDeleting ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 6: ADD SUBJECT                                      */}
      {/* ========================================================= */}
      <Dialog open={isAddSubjectOpen} onOpenChange={setIsAddSubjectOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Add Course to Curriculum</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Add a core subject, lab, or elective to the institutional course catalog.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddSubject} className="space-y-3 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Subject Code</Label>
              <Input
                placeholder="e.g. CSC801, CSL801"
                value={subCode}
                onChange={(e) => setSubCode(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Subject Name</Label>
              <Input
                placeholder="e.g. Distributed Computing"
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
                required
                className="h-10 bg-background border-border text-sm"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Branch</Label>
                <Select value={subBranch} onValueChange={setSubBranch}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BRANCHES.filter((b) => b !== "All").map((b) => (
                      <SelectItem key={b} value={b} className="text-xs">
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Year</Label>
                <Select value={subYear} onValueChange={setSubYear}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {YEARS.filter((y) => y !== "All").map((y) => (
                      <SelectItem key={y} value={y} className="text-xs">
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Semester</Label>
                <Select value={subSemester} onValueChange={setSubSemester}>
                  <SelectTrigger className="h-10 bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["1", "2", "3", "4", "5", "6", "7", "8"].map((s) => (
                      <SelectItem key={s} value={s} className="text-xs">
                        Sem {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter className="pt-3 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAddSubjectOpen(false)}
                className="h-10 text-xs border-border"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmittingSubject}
                className="h-10 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isSubmittingSubject ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}
                Save Course
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================= */}
      {/* MODAL 7: DELETE SUBJECT                                   */}
      {/* ========================================================= */}
      <Dialog open={!!subjectToDelete} onOpenChange={(open) => !open && setSubjectToDelete(null)}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">Delete Course</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Are you sure you want to remove {subjectToDelete?.code} ({subjectToDelete?.name}) from the catalog?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="pt-2 gap-2">
            <Button
              variant="outline"
              onClick={() => setSubjectToDelete(null)}
              className="h-10 text-xs border-border"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteSubject}
              className="h-10 text-xs font-semibold"
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MobileBottomNav />
    </div>
  );
}
