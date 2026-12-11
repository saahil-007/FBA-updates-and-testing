import { useEffect, useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, authApi, getStoredUser } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, Plus, LogOut, ArrowLeft, Camera, Users, MapPin, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { API_URL } from "@/config";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { validateClassroom } from "@/lib/classroomValidation";

const DEFAULT_GEOFENCE_RADIUS = 50;

const TIME_SLOTS = [
  { label: "10:00 AM", value: "10:00" },
  { label: "11:00 AM", value: "11:00" },
  { label: "12:00 Noon", value: "12:00" },
  { label: "01:45 PM", value: "13:45" },
  { label: "02:45 PM", value: "14:45" },
  { label: "03:45 PM", value: "15:45" },
  { label: "04:45 PM", value: "16:45" },
];

const NewAttendance = () => {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [user, setUser] = useState<any>(null);
  const navigate = useNavigate();

  // Data from Supabase
  const [branches, setBranches] = useState<any[]>([]);
  const [years, setYears] = useState<any[]>([]);
  const [divisions, setDivisions] = useState<any[]>([]);
  const [subjects, setSubjects] = useState<any[]>([]);

  // Form state
  const [formData, setFormData] = useState({
    branch: "",
    year: "",
    division: "",
    subject: "",
    classroom: "",
    startTime: "",
    duration: "1",
  });

  // Mode selection state
  const [showModeSelection, setShowModeSelection] = useState(false);
  const [createdSessionId, setCreatedSessionId] = useState<string | null>(null);
  const [createdSessionInfo, setCreatedSessionInfo] = useState<any>(null);
  
  // Teacher location state
  const [teacherLocation, setTeacherLocation] = useState<{lat: number, lon: number} | null>(null);
  const [capturingLocation, setCapturingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  
  // Classroom validation state
  const [classroomError, setClassroomError] = useState<string | null>(null);
  const [useGeofencing, setUseGeofencing] = useState(true);

  useEffect(() => {
    checkUser();
    fetchData();
  }, []);

  // Filter subjects based on selected year
  const filteredSubjects = useMemo(() => {
    if (!formData.year) return subjects;
    return subjects.filter(s => !s.year || s.year.toUpperCase() === formData.year.toUpperCase());
  }, [subjects, formData.year]);

  // Reset subject if it doesn't match selected year
  useEffect(() => {
    if (formData.year && formData.subject) {
      const match = filteredSubjects.some(s => s.code === formData.subject);
      if (!match) {
        setFormData(prev => ({ ...prev, subject: "" }));
      }
    }
  }, [formData.year, filteredSubjects]);

  // Update duration based on subject code (2 hours for CSL core labs and CSDL elective labs)
  useEffect(() => {
    if (formData.subject) {
      const selectedSubject = subjects.find(s => s.code === formData.subject);
      if (selectedSubject && (selectedSubject.code.startsWith("CSL") || selectedSubject.code.startsWith("CSDL"))) {
        setFormData(prev => ({ ...prev, duration: "2" }));
      } else {
        setFormData(prev => ({ ...prev, duration: "1" }));
      }
    }
  }, [formData.subject, subjects]);

  const checkUser = async () => {
    const stored = getStoredUser();
    if (!stored) {
      navigate("/login");
    } else {
      setUser(stored);
    }
  };

  const fetchData = async () => {
    try {
      const meta = await apiFetch("/metadata");
      setBranches(meta.branches || []);
      setYears(meta.academic_years || []);
      setDivisions(meta.divisions || []);
      setSubjects(meta.subjects || []);
    } catch (error) {
      console.error("Error fetching data:", error);
      toast.error("Failed to load session configuration");
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    authApi.logout();
    navigate("/login");
  };

  // Capture teacher's GPS location
  const captureTeacherLocation = (): Promise<{lat: number, lon: number} | null> => {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        setLocationError("Geolocation is not supported by your browser");
        resolve(null);
        return;
      }

      navigator.geolocation.getCurrentPosition(
        (position) => {
          const location = {
            lat: Number(position.coords.latitude.toFixed(6)),
            lon: Number(position.coords.longitude.toFixed(6))
          };
          setTeacherLocation(location);
          setLocationError(null);
          resolve(location);
        },
        (err) => {
          console.error("Geolocation error:", err);
          setLocationError("Unable to get your location. Please enable location permissions.");
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 }
      );
    });
  };

  // Auto-capture location on mount (after function is defined)
  useEffect(() => {
    captureTeacherLocation();
  }, []);

  const handleClassroomChange = (value: string) => {
    setFormData(prev => ({ ...prev, classroom: value }));
    
    if (value.trim() === '') {
      setClassroomError(null);
      return;
    }
    
    const validation = validateClassroom(value);
    if (!validation.isValid) {
      setClassroomError(validation.error || 'Invalid classroom');
    } else {
      setClassroomError(null);
    }
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.branch || !formData.year || !formData.division || !formData.subject || !formData.classroom || !formData.startTime) {
      toast.error("Please fill all fields");
      return;
    }

    // Validate classroom
    const classroomValidation = validateClassroom(formData.classroom);
    if (!classroomValidation.isValid) {
      toast.error(classroomValidation.error || "Invalid classroom number");
      setClassroomError(classroomValidation.error || "Invalid classroom number");
      return;
    }

    setSubmitting(true);
    setCapturingLocation(true);
    
    try {
      let location = null;
      if (useGeofencing) {
        toast.info("Capturing your location...");
        location = await captureTeacherLocation();
        
        if (!location) {
          toast.error("Location capture failed! Teacher location is required when geofencing is enabled.");
          setSubmitting(false);
          setCapturingLocation(false);
          return;
        } else {
          toast.success(`Location captured: ${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`);
        }
      }

      // Calculate end time
      const [hours, minutes] = formData.startTime.split(':');
      const endHours = (parseInt(hours) + parseInt(formData.duration)) % 24;
      const endTime = `${endHours.toString().padStart(2, '0')}:${minutes}`;

      const selectedSubject = subjects.find(s => s.code === formData.subject);

      const data = await apiFetch("/sessions", {
        method: "POST",
        body: JSON.stringify({
          branch: formData.branch,
          year: formData.year,
          division: formData.division,
          subject: selectedSubject?.name || formData.subject,
          class_name: formData.classroom,
          start_time: formData.startTime,
          end_time: endTime,
          teacher_latitude: useGeofencing ? location?.lat : null,
          teacher_longitude: useGeofencing ? location?.lon : null,
          geofence_radius: useGeofencing ? DEFAULT_GEOFENCE_RADIUS : 0,
          use_teacher_location: useGeofencing,
        }),
      });

      // Cache face descriptors in browser for faster processing
      try {
        const res = await apiFetch(`/sessions/${data.id}/students?include_descriptors=true`);
        const studentsData = (res.students || []).filter((s: any) => s.face_descriptor);
        if (studentsData.length > 0) {
          const cacheKey = `descriptors_${formData.branch}_${formData.year}_${formData.division}`;
          localStorage.setItem(cacheKey, JSON.stringify(studentsData));
          console.log(`Cached ${studentsData.length} descriptors for ${cacheKey}`);
        }
      } catch (cacheError) {
        console.error("Failed to cache descriptors:", cacheError);
      }

      // Call backend to pre-load embeddings
      try {
        const beResponse = await fetch(`${API_URL}/load-session-embeddings/${data.id}`, { method: 'POST' });
        if (beResponse.status === 503) {
          const errorData = await beResponse.json();
          const detail = errorData.detail;
          if (typeof detail === 'object') {
            toast.warning(`Backend is still starting: ${detail.init_status}. Please wait a minute before starting the camera.`);
          } else {
            toast.warning("Backend is still initializing. Please wait a minute.");
          }
        }
      } catch (beError) {
        console.error("Backend pre-load failed:", beError);
      }

      toast.success("Session created successfully");
      setCreatedSessionId(data.id);
      setCreatedSessionInfo(data);
      setShowModeSelection(true);
    } catch (error: any) {
      toast.error(error.message || "Failed to create session");
    } finally {
      setSubmitting(false);
      setCapturingLocation(false);
    }
  };

  const handleModeSelection = async (mode: 'teacher' | 'student') => {
    if (!createdSessionId) return;
    
    try {
      await apiFetch(`/sessions/${createdSessionId}`, {
        method: "PATCH",
        body: JSON.stringify({ capture_mode: mode }),
      });
    } catch {
      toast.error("Failed to set capture mode");
      return;
    }
    
    setShowModeSelection(false);
    
    if (mode === 'teacher') {
      // v1: Handle Yourself mode - teacher captures students
      navigate(`/teacher/new-attendance/v1/${createdSessionId}`);
    } else {
      // v2: Let Students Capture mode - students self-capture
      navigate(`/teacher/new-attendance/v2/${createdSessionId}`);
    }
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
      {/* Header */}
      <header className="sticky top-0 z-50 bg-background border-b border-border safe-top">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2 h-14 px-4">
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
            <h1 className="text-base font-bold font-poppins truncate">New Session</h1>
          </div>
          <Button 
            variant="ghost" 
            size="icon" 
            aria-label="Logout"
            onClick={handleLogout}
            className="h-10 w-10 shrink-0 text-muted-foreground hover:text-red-400 touch-manipulation"
            title="Logout"
          >
            <LogOut className="h-5 w-5" />
          </Button>
        </div>
      </header>

      <main className="px-4 py-4 max-w-lg mx-auto">
        <form onSubmit={handleCreateSession} className="space-y-4">
          {/* Class Configuration */}
          <Card className="bg-card/50">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">Class Configuration</CardTitle>
              <CardDescription className="text-xs">
                Select the class details
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                {/* Branch */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Branch</Label>
                  <Select onValueChange={(v) => setFormData({...formData, branch: v})}>
                    <SelectTrigger className="h-11 bg-background border-border text-sm">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map(b => (
                        <SelectItem key={b.name} value={b.name}>{b.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Year */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Year</Label>
                  <Select onValueChange={(v) => setFormData({...formData, year: v})}>
                    <SelectTrigger className="h-11 bg-background border-border text-sm">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {years.map(y => (
                        <SelectItem key={y.name} value={y.name}>{y.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Division */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Division</Label>
                  <Select onValueChange={(v) => setFormData({...formData, division: v})}>
                    <SelectTrigger className="h-11 bg-background border-border text-sm">
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      {divisions.map(d => (
                        <SelectItem key={d.name} value={d.name}>{d.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Classroom */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Room No.</Label>
                  <Input
                    type="number"
                    placeholder="301-310 (Floors 3-11)"
                    min="301"
                    max="1110"
                    className={`h-11 bg-background border-border text-sm ${classroomError ? 'border-red-500' : ''}`}
                    value={formData.classroom}
                    onChange={(e) => handleClassroomChange(e.target.value)}
                    required
                  />
                  {classroomError && (
                    <p className="text-xs text-red-500 mt-1">{classroomError}</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Subject & Time */}
          <Card className="bg-card/50">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-base">Subject & Time</CardTitle>
              <CardDescription className="text-xs">
                Configure the session details
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-4">
              {/* Subject */}
              <div className="space-y-1.5">
                <Label className="text-xs">Subject {formData.year ? `(for ${formData.year})` : ""}</Label>
                <Select 
                  value={formData.subject} 
                  onValueChange={(v) => setFormData({...formData, subject: v})}
                >
                  <SelectTrigger className="h-11 bg-background border-border text-sm">
                    <SelectValue placeholder={formData.year ? "Select Subject" : "Select Year first"} />
                  </SelectTrigger>
                  <SelectContent className="max-h-[300px]">
                    {filteredSubjects.length === 0 ? (
                      <div className="p-3 text-xs text-muted-foreground text-center">No subjects found for this year</div>
                    ) : (
                      filteredSubjects.map(s => (
                        <SelectItem key={s.code} value={s.code} className="text-sm">
                          <span className="font-medium">{s.code}</span>
                          <span className="text-muted-foreground ml-2">{s.name}</span>
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {/* Start Time */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Start Time</Label>
                  <Select 
                    value={formData.startTime} 
                    onValueChange={(v) => setFormData({...formData, startTime: v})}
                  >
                    <SelectTrigger className="h-11 bg-background border-border text-sm">
                      <SelectValue placeholder="Select Time" />
                    </SelectTrigger>
                    <SelectContent>
                      {TIME_SLOTS.map((slot) => (
                        <SelectItem key={slot.value} value={slot.value}>{slot.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Duration */}
                <div className="space-y-1.5">
                  <Label className="text-xs">Duration</Label>
                  <Select 
                    value={formData.duration} 
                    onValueChange={(v) => setFormData({...formData, duration: v})}
                  >
                    <SelectTrigger className="h-11 bg-background border-border text-sm">
                      <SelectValue placeholder="Duration" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1 Hour</SelectItem>
                      <SelectItem value="2">2 Hours</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Geofencing Enable / Disable Toggle */}
              <div className="pt-2 border-t border-border mt-4">
                <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-background border border-border">
                  <div className="min-w-0">
                    <Label className="text-xs font-semibold">GPS Geofencing</Label>
                    <p className="text-[11px] text-muted-foreground">Restrict student attendance to classroom radius (50m)</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUseGeofencing(!useGeofencing)}
                    className={`shrink-0 px-3.5 py-2 rounded-md text-xs font-semibold transition-colors touch-manipulation ${
                      useGeofencing 
                        ? "bg-primary text-primary-foreground" 
                        : "bg-muted text-muted-foreground hover:bg-accent"
                    }`}
                  >
                    {useGeofencing ? "Enabled" : "Disabled"}
                  </button>
                </div>
              </div>

              {/* Location Status */}
              <div className={`pt-2 mt-4 ${!useGeofencing ? 'opacity-50 pointer-events-none' : ''}`}>
                <div className="flex items-center justify-between mb-2">
                  <Label className="text-xs font-semibold flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" />
                    Teacher Location
                  </Label>
                  {teacherLocation ? (
                    <span className="text-[10px] text-green-500 font-medium flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>
                      Captured
                    </span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground font-medium">Not Captured</span>
                  )}
                </div>
                
                {locationError ? (
                  <div className="bg-red-500/10 border border-red-500/20 rounded-md p-2 text-xs text-red-600 mb-2">
                    {locationError}
                  </div>
                ) : null}

                <div className="flex gap-2">
                   <div className="flex-1 bg-muted/50 rounded-md p-2 text-xs text-muted-foreground font-mono truncate">
                      {teacherLocation 
                        ? `${teacherLocation.lat.toFixed(6)}, ${teacherLocation.lon.toFixed(6)}`
                        : "Waiting for capture..."}
                   </div>
                   <Button 
                      type="button" 
                      variant="outline" 
                      size="icon" 
                      className="h-8 w-8"
                      onClick={() => {
                        toast.info("Refetching location...");
                        captureTeacherLocation();
                      }}
                      disabled={capturingLocation}
                   >
                     <RefreshCw className={`w-3.5 h-3.5 ${capturingLocation ? 'animate-spin' : ''}`} />
                   </Button>
                </div>
                <p className="text-[10px] text-muted-foreground mt-1.5">
                  * Location is mandatory for student self-capture sessions.
                </p>
              </div>
            </CardContent>
            <CardFooter className="p-4 pt-0">
              <Button 
                type="submit" 
                className="w-full h-12 text-sm font-semibold"
                disabled={submitting || capturingLocation}
              >
                {submitting || capturingLocation ? (
                  <Loader2 className="w-5 h-5 animate-spin mr-2" />
                ) : (
                  <Plus className="w-5 h-5 mr-2" />
                )}
                Create Attendance Session
              </Button>
            </CardFooter>
          </Card>
        </form>

      </main>

      <MobileBottomNav />

      {/* Mode Selection Dialog */}
      <Dialog open={showModeSelection} onOpenChange={setShowModeSelection}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-center text-xl">Choose Capture Mode</DialogTitle>
            <DialogDescription className="text-center">
              How would you like to handle attendance?
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <Button
              onClick={() => handleModeSelection('teacher')}
              variant="outline"
              className="h-auto p-6 flex flex-col items-center gap-3 border-2 hover:border-primary hover:bg-primary/5"
            >
              <Camera className="w-8 h-8 text-primary" />
              <div className="text-center">
                <div className="font-semibold text-base">Handle Yourself</div>
                <div className="text-xs text-muted-foreground mt-1">
                  Use your device to capture all students
                </div>
              </div>
            </Button>
            
            <Button
              onClick={() => handleModeSelection('student')}
              variant="outline"
              className="h-auto p-6 flex flex-col items-center gap-3 border-2 hover:border-primary hover:bg-primary/5"
            >
              <Users className="w-8 h-8 text-primary" />
              <div className="text-center">
                <div className="font-semibold text-base">Let Students Capture</div>
                <div className="text-xs text-muted-foreground mt-1">
                  Students mark their own attendance via link
                </div>
              </div>
            </Button>
          </div>
        </DialogContent>
      </Dialog>


    </div>
  );
};

export default NewAttendance;
