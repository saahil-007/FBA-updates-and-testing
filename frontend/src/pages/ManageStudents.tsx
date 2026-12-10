import { useEffect, useState, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, getStoredUser, getToken } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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
  Sparkles,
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

const BRANCHES = ["All", "Computer", "IT", "Mechanical", "Civil", "AI & DS"];
const YEARS = ["All", "FE", "SE", "TE", "BE"];
const DIVISIONS = ["All", "A", "B", "C"];

export default function ManageStudents() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Core state
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filters state
  const [selectedBranch, setSelectedBranch] = useState("All");
  const [selectedYear, setSelectedYear] = useState("All");
  const [selectedDivision, setSelectedDivision] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");

  // Add Student modal state
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formName, setFormName] = useState("");
  const [formRoll, setFormRoll] = useState("");
  const [formBranch, setFormBranch] = useState("Computer");
  const [formYear, setFormYear] = useState("TE");
  const [formDivision, setFormDivision] = useState("A");
  const [formBatch, setFormBatch] = useState("");

  // Photo upload modal state
  const [activeStudentForPhoto, setActiveStudentForPhoto] = useState<StudentRecord | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Delete modal state
  const [studentToDelete, setStudentToDelete] = useState<StudentRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    const user = getStoredUser();
    if (!user) {
      navigate("/login");
      return;
    }
    fetchStudents();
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

  // Re-fetch on filter change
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

  // Handle Add Student
  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formRoll.trim()) {
      toast.error("Please enter both student name and roll number");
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

  // Handle file selection for face photo enrollment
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

  // Submit Photo for Embedding Generation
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

      // Update student record in state
      setStudents((prev) =>
        prev.map((s) => (s.id === activeStudentForPhoto.id ? { ...s, has_face_enrolled: true } : s))
      );

      // Reset modal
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

  // Handle Delete Student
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

  return (
    <div className="min-h-screen bg-background text-foreground pb-24 md:pb-12">
      {/* Sticky Header */}
      <header className="sticky top-0 z-40 bg-background/95 backdrop-blur-xl border-b border-border safe-top">
        <div className="max-w-4xl mx-auto flex items-center justify-between h-14 px-4">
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
              <h1 className="text-base sm:text-lg font-bold font-poppins leading-none">
                Class Directory
              </h1>
              <p className="text-[11px] text-muted-foreground mt-0.5">Database & Face Enrolment</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={fetchStudents}
              disabled={refreshing}
              className="h-9 text-xs border-border"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${refreshing ? "animate-spin" : ""}`} />
              Sync
            </Button>
            <Button
              size="sm"
              onClick={() => setIsAddOpen(true)}
              className="h-9 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
            >
              <UserPlus className="w-3.5 h-3.5 mr-1.5" />
              Add Student
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-4 space-y-4">
        {/* Stats Grid - Solid dark cards, no gradients */}
        <div className="grid grid-cols-3 gap-3">
          <Card className="bg-card/60 border border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-primary" />
                Total
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-2xl font-bold font-poppins">{stats.total}</div>
            </CardContent>
          </Card>

          <Card className="bg-card/60 border border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />
                Enrolled
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-2xl font-bold text-green-500 font-poppins">{stats.enrolled}</div>
            </CardContent>
          </Card>

          <Card className="bg-card/60 border border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-yellow-500" />
                Missing Face
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-2xl font-bold text-yellow-500 font-poppins">{stats.missing}</div>
            </CardContent>
          </Card>
        </div>

        {/* Filters and Search Bar */}
        <Card className="bg-card/40 border border-border p-3 space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-3 text-muted-foreground pointer-events-none" />
            <Input
              type="text"
              placeholder="Search by student name or roll number..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 bg-background/60 border-input h-10 text-sm"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">Branch</label>
              <Select value={selectedBranch} onValueChange={setSelectedBranch}>
                <SelectTrigger className="h-9 text-xs bg-background/60 border-input">
                  <SelectValue placeholder="Branch" />
                </SelectTrigger>
                <SelectContent className="bg-card border-border">
                  {BRANCHES.map((b) => (
                    <SelectItem key={b} value={b} className="text-xs">
                      {b}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">Year</label>
              <Select value={selectedYear} onValueChange={setSelectedYear}>
                <SelectTrigger className="h-9 text-xs bg-background/60 border-input">
                  <SelectValue placeholder="Year" />
                </SelectTrigger>
                <SelectContent className="bg-card border-border">
                  {YEARS.map((y) => (
                    <SelectItem key={y} value={y} className="text-xs">
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-[10px] text-muted-foreground mb-1 block">Division</label>
              <Select value={selectedDivision} onValueChange={setSelectedDivision}>
                <SelectTrigger className="h-9 text-xs bg-background/60 border-input">
                  <SelectValue placeholder="Div" />
                </SelectTrigger>
                <SelectContent className="bg-card border-border">
                  {DIVISIONS.map((d) => (
                    <SelectItem key={d} value={d} className="text-xs">
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </Card>

        {/* Student Records List */}
        <Card className="bg-card/40 border border-border overflow-hidden">
          <CardHeader className="p-4 pb-3 border-b border-border/60 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">Student Directory</CardTitle>
              <p className="text-xs text-muted-foreground">
                Showing {students.length} students matching active filters
              </p>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {loading ? (
              <div className="flex flex-col items-center justify-center py-12 gap-2 text-muted-foreground">
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
                <span className="text-xs">Loading database records...</span>
              </div>
            ) : students.length === 0 ? (
              <div className="text-center py-12 px-4 space-y-3">
                <Users className="w-10 h-10 mx-auto text-muted-foreground/40" />
                <p className="text-sm text-muted-foreground font-medium">No students found</p>
                <p className="text-xs text-muted-foreground/70 max-w-sm mx-auto">
                  Try clearing the filters or click "Add Student" to create a new class record.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setIsAddOpen(true)}
                  className="mt-2 text-xs border-primary/40 text-primary hover:bg-primary/10"
                >
                  <UserPlus className="w-3.5 h-3.5 mr-1" />
                  Add First Student
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {students.map((student) => (
                  <div
                    key={student.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 gap-3 hover:bg-accent/20 transition-colors"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-secondary border border-border flex items-center justify-center font-bold text-xs font-poppins flex-shrink-0 text-foreground">
                        {student.roll_no}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm truncate">{student.name}</span>
                          <span className="text-[11px] px-2 py-0.5 rounded bg-secondary text-muted-foreground">
                            Roll {student.roll_no}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
                          <span>
                            {student.branch} • {student.year} • Div {student.division}
                          </span>
                          {student.batch && <span>(Batch {student.batch})</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2 pl-12 sm:pl-0">
                      {student.has_face_enrolled ? (
                        <Badge
                          variant="outline"
                          className="text-[11px] border-green-500/30 text-green-400 bg-green-500/10 px-2 py-0.5"
                        >
                          <CheckCircle2 className="w-3 h-3 mr-1" />
                          Enrolled
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[11px] border-yellow-500/30 text-yellow-400 bg-yellow-500/10 px-2 py-0.5"
                        >
                          <AlertCircle className="w-3 h-3 mr-1" />
                          Not Enrolled
                        </Badge>
                      )}

                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs px-2.5 border-border hover:bg-primary/10 hover:text-primary"
                          onClick={() => {
                            setActiveStudentForPhoto(student);
                            setPhotoFile(null);
                            setPhotoPreview(null);
                          }}
                          title="Upload new face photo"
                        >
                          <Camera className="w-3.5 h-3.5 mr-1" />
                          {student.has_face_enrolled ? "Update Photo" : "Enroll Face"}
                        </Button>

                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 p-0 text-muted-foreground hover:text-red-400 hover:bg-red-500/10"
                          onClick={() => setStudentToDelete(student)}
                          title="Delete student"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      {/* Add Student Modal */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="bg-card border-border max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold font-poppins flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-primary" />
              Add Student to Class
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Create a new student profile in the database. Face enrollment can be performed
              immediately or afterwards.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddStudent} className="space-y-3.5">
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">
                Full Name *
              </label>
              <Input
                type="text"
                placeholder="e.g. Rahul Sharma"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                required
                className="h-10 text-sm bg-background border-input"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">
                  Roll Number *
                </label>
                <Input
                  type="text"
                  placeholder="e.g. 42"
                  value={formRoll}
                  onChange={(e) => setFormRoll(e.target.value)}
                  required
                  className="h-10 text-sm bg-background border-input"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">
                  Batch (Optional)
                </label>
                <Input
                  type="text"
                  placeholder="e.g. A2"
                  value={formBatch}
                  onChange={(e) => setFormBatch(e.target.value)}
                  className="h-10 text-sm bg-background border-input"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Branch</label>
                <Select value={formBranch} onValueChange={setFormBranch}>
                  <SelectTrigger className="h-9 text-xs bg-background border-input">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-border">
                    {BRANCHES.filter((b) => b !== "All").map((b) => (
                      <SelectItem key={b} value={b} className="text-xs">
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Year</label>
                <Select value={formYear} onValueChange={setFormYear}>
                  <SelectTrigger className="h-9 text-xs bg-background border-input">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-border">
                    {YEARS.filter((y) => y !== "All").map((y) => (
                      <SelectItem key={y} value={y} className="text-xs">
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Div</label>
                <Select value={formDivision} onValueChange={setFormDivision}>
                  <SelectTrigger className="h-9 text-xs bg-background border-input">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-card border-border">
                    {DIVISIONS.filter((d) => d !== "All").map((d) => (
                      <SelectItem key={d} value={d} className="text-xs">
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAddOpen(false)}
                className="text-xs border-border"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                className="text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                    Saving...
                  </>
                ) : (
                  "Create Student"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Photo Enrollment & Safe Embedding Generation Modal */}
      <Dialog
        open={Boolean(activeStudentForPhoto)}
        onOpenChange={(open) => !open && setActiveStudentForPhoto(null)}
      >
        <DialogContent className="bg-card border-border max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold font-poppins flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              Enroll Face Embedding
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Upload a clear photo for{" "}
              <strong className="text-foreground">{activeStudentForPhoto?.name}</strong> (Roll:{" "}
              {activeStudentForPhoto?.roll_no}). The server will safely detect the face, extract a
              512-d normalized vector, and save it.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <input
              type="file"
              ref={fileInputRef}
              accept="image/*"
              className="hidden"
              onChange={handlePhotoSelect}
            />

            {photoPreview ? (
              <div className="relative aspect-square max-w-[240px] mx-auto rounded-xl overflow-hidden border border-border bg-black/40">
                <img
                  src={photoPreview}
                  alt="Face preview"
                  className="w-full h-full object-cover"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  className="absolute bottom-2 right-2 text-xs bg-background/80 backdrop-blur-md border-border"
                >
                  Change
                </Button>
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:border-primary/50 transition-colors bg-secondary/20 space-y-2"
              >
                <div className="w-12 h-12 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto">
                  <Upload className="w-6 h-6" />
                </div>
                <p className="text-sm font-semibold">Tap to select student photo</p>
                <p className="text-xs text-muted-foreground">
                  JPG, PNG, or WebP. Face must be unobstructed and centered.
                </p>
              </div>
            )}
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setActiveStudentForPhoto(null)}
              className="text-xs border-border"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!photoFile || isUploadingPhoto}
              onClick={handleUploadPhoto}
              className="text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isUploadingPhoto ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  Generating Embedding...
                </>
              ) : (
                "Enroll Face"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Modal */}
      <Dialog
        open={Boolean(studentToDelete)}
        onOpenChange={(open) => !open && setStudentToDelete(null)}
      >
        <DialogContent className="bg-card border-border max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-red-400 flex items-center gap-2">
              <Trash2 className="w-4 h-4" />
              Delete Student Record?
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Are you sure you want to delete{" "}
              <strong className="text-foreground">{studentToDelete?.name}</strong> (Roll:{" "}
              {studentToDelete?.roll_no})? This will also remove their attendance history.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="pt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setStudentToDelete(null)}
              className="text-xs border-border"
            >
              Keep
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={isDeleting}
              onClick={handleDeleteStudent}
              className="text-xs font-semibold"
            >
              {isDeleting ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MobileBottomNav />
    </div>
  );
}
