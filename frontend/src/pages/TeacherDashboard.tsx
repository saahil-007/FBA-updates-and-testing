import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, authApi, getStoredUser } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, LogOut, User, Camera, History, Users, CheckCircle, Activity, ChevronRight, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { MobileBottomNav } from "@/components/MobileBottomNav";

const TeacherDashboard = () => {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<any>(null);
  const [stats, setStats] = useState({
    totalSessions: 0,
    totalAttendance: 0,
    activeSessions: 0,
  });
  const [recentSessions, setRecentSessions] = useState<any[]>([]);
  const navigate = useNavigate();

  useEffect(() => {
    checkUser();
    fetchStats();
  }, []);

  const checkUser = async () => {
    const stored = getStoredUser();
    if (!stored) {
      navigate("/login");
    } else {
      setUser(stored);
    }
  };

  const fetchStats = async () => {
    try {
      setLoading(true);
      const data = await apiFetch("/dashboard/stats");
      setStats({
        totalSessions: data.totalSessions || 0,
        totalAttendance: data.totalAttendance || 0,
        activeSessions: data.activeSessions || 0,
      });
      setRecentSessions(data.recentSessions || []);
    } catch (error) {
      console.error("Error fetching stats:", error);
      toast.error("Failed to load dashboard insights");
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    authApi.logout();
    navigate("/login");
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-24 lg:pb-8">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-50 bg-background border-b border-border safe-top">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2 h-14 px-3 sm:px-4">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-lg font-bold font-poppins">FBA</h1>
            <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-md font-medium border border-primary/20">
              Teacher
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button 
              variant="ghost" 
              size="icon" 
              aria-label="Logout"
              onClick={handleLogout}
              className="h-10 w-10 text-muted-foreground hover:text-red-400 touch-manipulation"
            >
              <LogOut className="w-5 h-5" />
            </Button>
          </div>
        </div>
      </header>

      <main className="px-3 sm:px-4 py-4 space-y-4 max-w-3xl mx-auto">
        {/* Welcome Section */}
        <div className="space-y-1">
          <h2 className="text-xl font-bold tracking-tight">Dashboard</h2>
          <p className="text-sm text-muted-foreground truncate">
            {user?.email?.split('@')[0] || 'Welcome back'}
          </p>
        </div>

        {/* Quick Actions - Large Touch-Friendly Buttons */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Button 
            className="h-24 flex-col gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 rounded-xl p-2 touch-manipulation"
            onClick={() => navigate("/teacher/new-attendance")}
          >
            <Camera className="w-6 h-6 shrink-0" />
            <div className="text-center min-w-0 w-full">
              <div className="font-semibold text-[11px] sm:text-xs leading-tight truncate">Take Attendance</div>
              <div className="text-[10px] opacity-80 mt-0.5 truncate">New Session</div>
            </div>
          </Button>

          <Button 
            variant="outline"
            className="h-24 flex-col gap-1.5 border border-border bg-card hover:bg-accent rounded-xl p-2 touch-manipulation"
            onClick={() => navigate("/teacher/students")}
          >
            <SlidersHorizontal className="w-6 h-6 text-primary shrink-0" />
            <div className="text-center min-w-0 w-full">
              <div className="font-semibold text-[11px] sm:text-xs leading-tight truncate">Management</div>
              <div className="text-[10px] text-muted-foreground mt-0.5 truncate">Students & Subjects</div>
            </div>
          </Button>

          <Button 
            variant="outline"
            className="h-24 flex-col gap-1.5 border border-border bg-card hover:bg-accent rounded-xl p-2 touch-manipulation"
            onClick={() => navigate("/teacher/past-sessions")}
          >
            <History className="w-6 h-6 text-primary shrink-0" />
            <div className="text-center min-w-0 w-full">
              <div className="font-semibold text-[11px] sm:text-xs leading-tight truncate">Past Sessions</div>
              <div className="text-[10px] text-muted-foreground mt-0.5 truncate">View History</div>
            </div>
          </Button>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
          <Card className="bg-card border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1 truncate">
                <Activity className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">Sessions</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-xl sm:text-2xl font-bold">{stats.totalSessions}</div>
            </CardContent>
          </Card>
          <Card className="bg-card border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1 truncate">
                <Users className="h-3.5 w-3.5 text-green-500 shrink-0" />
                <span className="truncate">Students</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-xl sm:text-2xl font-bold">{stats.totalAttendance}</div>
            </CardContent>
          </Card>
          <Card className="bg-card border-border">
            <CardHeader className="p-3 pb-1">
              <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-1 truncate">
                <CheckCircle className="h-3.5 w-3.5 text-yellow-500 shrink-0" />
                <span className="truncate">Active</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="text-xl sm:text-2xl font-bold">{stats.activeSessions}</div>
            </CardContent>
          </Card>
        </div>

        {/* Recent Sessions */}
        <Card className="bg-card/50">
          <CardHeader className="p-4 pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Recent Sessions</CardTitle>
              <Button 
                variant="ghost" 
                size="sm" 
                className="h-8 text-xs"
                onClick={() => navigate("/teacher/past-sessions")}
              >
                View All
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {recentSessions.length === 0 ? (
              <div className="text-center py-6 text-sm text-muted-foreground">
                No sessions yet
              </div>
            ) : (
              <div className="divide-y divide-border">
                {recentSessions.slice(0, 5).map((session) => (
                  <div 
                    key={session.id} 
                    className="flex items-center justify-between p-4 hover:bg-accent/30 cursor-pointer transition-colors active:bg-accent/50"
                    onClick={() => navigate(`/session/${session.id}`)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-sm truncate">
                        {session.subject || "General Session"}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {session.branch} • {session.year} • Div {session.division}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 ml-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${
                        session.status === 'active' 
                          ? 'bg-green-500/10 text-green-500' 
                          : 'bg-muted text-muted-foreground'
                      }`}>
                        {session.status === 'active' ? 'Active' : 'Completed'}
                      </span>
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      <MobileBottomNav />
    </div>
  );
};

export default TeacherDashboard;
