import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardDescription, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
  Loader2,
  ArrowLeft,
  Calendar,
  ChevronRight,
  Search,
  Filter,
  X,
  Plus,
  RefreshCw,
  Camera,
  Copy,
  StopCircle,
  Trash2,
  Users,
  MapPin,
  Settings2,
} from "lucide-react";
import { toast } from "sonner";

import { apiFetch } from "@/lib/api";
import { isSessionGeofencingEnabled } from "@/lib/geofence";
import { MobileBottomNav } from "@/components/MobileBottomNav";

interface SessionItem {
  id: string;
  subject?: string;
  branch?: string;
  year?: string;
  division?: string;
  class_name?: string;
  classroom?: string;
  capture_mode?: string;
  status: string;
  created_at: string;
  attendance_count?: number;
  use_teacher_location?: boolean;
  geofence_radius?: number;
}

type StatusFilter = "all" | "active" | "completed";

const TeacherPastSessions = () => {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dateFilter, setDateFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [endingId, setEndingId] = useState<string | null>(null);
  const [sessionToDelete, setSessionToDelete] = useState<SessionItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();

  const fetchSessions = async (silent = false) => {
    try {
      if (!silent) setRefreshing(true);
      const data = await apiFetch("/sessions");
      setSessions(Array.isArray(data) ? data : []);
    } catch (error) {
      console.error("Error fetching sessions:", error);
      if (!silent) toast.error("Failed to load sessions");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void fetchSessions();
  }, []);

  const activeCount = useMemo(
    () => sessions.filter((s) => s.status === "active").length,
    [sessions]
  );
  const completedCount = useMemo(
    () => sessions.filter((s) => s.status !== "active").length,
    [sessions]
  );

  // Poll every 5s while there are active sessions so live attendance counts stay fresh
  useEffect(() => {
    if (activeCount === 0) return;
    const interval = window.setInterval(() => {
      void fetchSessions(true);
    }, 5000);
    return () => window.clearInterval(interval);
  }, [activeCount]);

  const filteredSessions = useMemo(() => {
    let result = [...sessions];

    if (statusFilter === "active") {
      result = result.filter((s) => s.status === "active");
    } else if (statusFilter === "completed") {
      result = result.filter((s) => s.status !== "active");
    }

    if (dateFilter) {
      result = result.filter((session) =>
        String(session.created_at || "").startsWith(dateFilter)
      );
    }

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim();
      result = result.filter(
        (session) =>
          session.subject?.toLowerCase().includes(query) ||
          session.branch?.toLowerCase().includes(query) ||
          session.year?.toLowerCase().includes(query) ||
          session.division?.toLowerCase().includes(query) ||
          session.class_name?.toLowerCase().includes(query) ||
          session.classroom?.toLowerCase().includes(query)
      );
    }

    // Keep active sessions prioritized on "all"
    result.sort((a, b) => {
      if (a.status === "active" && b.status !== "active") return -1;
      if (a.status !== "active" && b.status === "active") return 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    return result;
  }, [sessions, statusFilter, dateFilter, searchQuery]);

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) {
      return { month: "--", day: "--", time: "--" };
    }
    return {
      month: date.toLocaleDateString("en-US", { month: "short" }),
      day: String(date.getDate()),
      time: date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }),
    };
  };

  const clearFilters = () => {
    setDateFilter("");
    setSearchQuery("");
    setStatusFilter("all");
  };

  const handleOpenSession = (session: SessionItem) => {
    if (session.status === "active") {
      const modeSlug = session.capture_mode === "student" ? "v2" : "v1";
      navigate(`/teacher/new-attendance/${modeSlug}/${session.id}`);
    } else {
      navigate(`/session/${session.id}`);
    }
  };

  const handleCopyStudentLink = async (session: SessionItem) => {
    const url = `${window.location.origin}/student-capture/${session.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Student attendance link copied");
    } catch {
      toast.error("Unable to copy link");
    }
  };

  const handleEndSession = async (session: SessionItem) => {
    try {
      setEndingId(session.id);
      await apiFetch(`/sessions/${session.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "completed" }),
      });
      setSessions((prev) =>
        prev.map((item) =>
          item.id === session.id ? { ...item, status: "completed" } : item
        )
      );
      toast.success(`Ended session: ${session.subject || "General Session"}`);
    } catch (error: any) {
      toast.error(error?.message || "Failed to end session");
    } finally {
      setEndingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!sessionToDelete) return;
    try {
      setDeleting(true);
      await apiFetch(`/sessions/${sessionToDelete.id}`, {
        method: "DELETE",
      });
      setSessions((prev) => prev.filter((item) => item.id !== sessionToDelete.id));
      toast.success("Session deleted");
      setSessionToDelete(null);
    } catch (error: any) {
      toast.error(error?.message || "Failed to delete session");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground pb-24 lg:pb-10">
      {/* Sticky Header */}
      <header className="sticky top-0 z-40 bg-background border-b border-border safe-top">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2 h-14 px-3 sm:px-4">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Back to dashboard"
              onClick={() => navigate("/teacher/dashboard")}
              className="h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground touch-manipulation"
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold font-poppins truncate">
                Sessions
              </h1>
              <p className="text-[11px] text-muted-foreground truncate">
                Manage active sessions & history
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="outline"
              size="icon"
              aria-label="Refresh sessions"
              onClick={() => void fetchSessions()}
              disabled={refreshing}
              className="h-9 w-9 border-border bg-card touch-manipulation"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </Button>
            <Button
              size="sm"
              onClick={() => navigate("/teacher/new-attendance")}
              className="h-9 px-3 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 touch-manipulation"
            >
              <Plus className="h-4 w-4 mr-1 shrink-0" />
              New
            </Button>
          </div>
        </div>
      </header>

      <main className="px-3 sm:px-4 py-4 max-w-3xl mx-auto space-y-4">
        {/* Status Filter Tabs */}
        <div
          role="tablist"
          aria-label="Filter sessions by status"
          className="grid grid-cols-3 gap-1 bg-card border border-border p-1 rounded-xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "all"}
            onClick={() => setStatusFilter("all")}
            className={`min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors touch-manipulation ${
              statusFilter === "all"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            All ({sessions.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "active"}
            onClick={() => setStatusFilter("active")}
            className={`min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors touch-manipulation flex items-center justify-center gap-1.5 ${
              statusFilter === "active"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                activeCount > 0 ? "bg-green-400" : "bg-muted-foreground/40"
              }`}
            />
            Active ({activeCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "completed"}
            onClick={() => setStatusFilter("completed")}
            className={`min-h-[40px] px-2 py-1.5 rounded-lg text-xs font-semibold transition-colors touch-manipulation ${
              statusFilter === "completed"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/40"
            }`}
          >
            Completed ({completedCount})
          </button>
        </div>

        {/* Search & Date Filter */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search subject, class, room..."
              className="pl-9 h-10 bg-card pr-9 border-border text-sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center rounded-full bg-muted touch-manipulation"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-2 bg-card rounded-lg px-3 h-10 border border-border flex-1 sm:flex-initial">
              <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
              <input
                type="date"
                aria-label="Filter by date"
                className="bg-transparent border-none text-xs sm:text-sm focus:outline-none text-foreground w-full"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
              />
            </div>
            {(dateFilter || searchQuery || statusFilter !== "all") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={clearFilters}
                className="h-10 px-2.5 text-xs shrink-0 touch-manipulation"
              >
                Reset
              </Button>
            )}
          </div>
        </div>

        {/* Sessions List */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 space-y-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Loading sessions...</p>
          </div>
        ) : filteredSessions.length === 0 ? (
          <Card className="border-dashed bg-card border-border">
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <Filter className="h-10 w-10 text-muted-foreground mb-3 opacity-30" />
              <CardTitle className="text-base mb-1">No sessions found</CardTitle>
              <CardDescription className="text-xs max-w-xs">
                {searchQuery || dateFilter || statusFilter !== "all"
                  ? "No sessions match your current filter."
                  : "Start a new attendance session using the + button below."}
              </CardDescription>
              {(searchQuery || dateFilter || statusFilter !== "all") ? (
                <Button variant="link" onClick={clearFilters} className="mt-2 text-primary text-xs">
                  Clear Filters
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => navigate("/teacher/new-attendance")}
                  className="mt-4 bg-primary text-primary-foreground"
                >
                  <Plus className="w-4 h-4 mr-1.5" />
                  Create Session
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {filteredSessions.map((session) => {
              const dateInfo = formatDate(session.created_at);
              const isActive = session.status === "active";
              const isStudentMode = session.capture_mode === "student";
              const gpsEnabled = isSessionGeofencingEnabled(session);
              const roomLabel = session.class_name || session.classroom;
              const attendanceCount = session.attendance_count ?? 0;

              return (
                <Card
                  key={session.id}
                  className={`bg-card transition-colors overflow-hidden ${
                    isActive
                      ? "border-green-500/40"
                      : "border-border hover:border-border/80"
                  }`}
                >
                  <CardContent className="p-3.5 sm:p-4 space-y-3">
                    <div className="flex items-start gap-3">
                      {/* Date Badge */}
                      <div
                        className={`shrink-0 text-center rounded-lg p-2 min-w-[54px] ${
                          isActive ? "bg-green-500/10" : "bg-primary/10"
                        }`}
                      >
                        <div
                          className={`text-[10px] font-semibold uppercase ${
                            isActive ? "text-green-400" : "text-primary"
                          }`}
                        >
                          {dateInfo.month}
                        </div>
                        <div
                          className={`text-lg font-bold leading-tight ${
                            isActive ? "text-green-400" : "text-primary"
                          }`}
                        >
                          {dateInfo.day}
                        </div>
                      </div>

                      {/* Main Info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenSession(session)}
                            className="text-left min-w-0 flex-1 group"
                          >
                            <h3 className="font-semibold text-sm truncate group-hover:text-primary transition-colors">
                              {session.subject || "General Session"}
                            </h3>
                            <p className="text-xs text-muted-foreground truncate mt-0.5">
                              {session.branch} • {session.year} • Div {session.division}
                              {roomLabel ? ` • Room ${roomLabel}` : ""}
                            </p>
                          </button>

                          <Badge
                            variant="outline"
                            className={`shrink-0 text-[10px] px-2 py-0.5 font-medium ${
                              isActive
                                ? "bg-green-500/15 text-green-400 border-green-500/30"
                                : "bg-muted text-muted-foreground border-border"
                            }`}
                          >
                            {isActive ? "Active" : "Completed"}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px] text-muted-foreground">
                          <span>{dateInfo.time}</span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1 text-foreground font-medium">
                            <Users className="w-3 h-3 text-primary" />
                            {attendanceCount} marked
                          </span>
                          <span>•</span>
                          <span>{isStudentMode ? "Student Link" : "Teacher Scan"}</span>
                          {isStudentMode && (
                            <>
                              <span>•</span>
                              <span className="inline-flex items-center gap-1">
                                <MapPin className="w-3 h-3" />
                                {gpsEnabled ? "GPS On" : "GPS Off"}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Direct Management Controls */}
                    {isActive ? (
                      <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-border">
                        <Button
                          size="sm"
                          onClick={() => handleOpenSession(session)}
                          className="h-9 px-3 text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 flex-1 sm:flex-initial touch-manipulation"
                        >
                          <Settings2 className="w-3.5 h-3.5 mr-1.5 shrink-0" />
                          Manage
                        </Button>

                        {isStudentMode ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleCopyStudentLink(session)}
                            className="h-9 px-3 text-xs border-border bg-background hover:bg-accent flex-1 sm:flex-initial touch-manipulation"
                          >
                            <Copy className="w-3.5 h-3.5 mr-1.5 shrink-0" />
                            Copy Link
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/student/camera/${session.id}`)}
                            className="h-9 px-3 text-xs border-border bg-background hover:bg-accent flex-1 sm:flex-initial touch-manipulation"
                          >
                            <Camera className="w-3.5 h-3.5 mr-1.5 shrink-0" />
                            Scan Class
                          </Button>
                        )}

                        <Button
                          variant="outline"
                          size="sm"
                          disabled={endingId === session.id}
                          onClick={() => void handleEndSession(session)}
                          className="h-9 px-3 text-xs border-amber-500/40 text-amber-400 hover:bg-amber-500/10 touch-manipulation"
                        >
                          {endingId === session.id ? (
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin shrink-0" />
                          ) : (
                            <StopCircle className="w-3.5 h-3.5 mr-1.5 shrink-0" />
                          )}
                          End Session
                        </Button>

                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${session.subject || "session"}`}
                          onClick={() => setSessionToDelete(session)}
                          className="h-9 w-9 text-muted-foreground hover:text-red-400 shrink-0 touch-manipulation ml-auto"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between pt-2 border-t border-border/60">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => navigate(`/session/${session.id}`)}
                          className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground touch-manipulation"
                        >
                          View Attendance Report
                          <ChevronRight className="w-3.5 h-3.5 ml-1" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${session.subject || "session"}`}
                          onClick={() => setSessionToDelete(session)}
                          className="h-8 w-8 text-muted-foreground hover:text-red-400 touch-manipulation"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </main>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(sessionToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleting) setSessionToDelete(null);
        }}
      >
        <DialogContent className="bg-card border-border text-foreground max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete Session?</DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              This will permanently remove{" "}
              <span className="font-semibold text-foreground">
                {sessionToDelete?.subject || "General Session"}
              </span>{" "}
              and its attendance records.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setSessionToDelete(null)}
              disabled={deleting}
              className="border-border"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
              disabled={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  Deleting...
                </>
              ) : (
                "Delete Session"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MobileBottomNav />
    </div>
  );
};

export default TeacherPastSessions;
