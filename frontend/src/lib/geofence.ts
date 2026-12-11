export interface GeofenceSessionLike {
  use_teacher_location?: boolean | null;
  geofence_radius?: number | null;
}

export interface StudentLocationLike {
  lat: number;
  lon: number;
  accuracy?: number;
}

/**
 * Determines whether GPS geofencing is active for an attendance session.
 * Geofencing is disabled if `use_teacher_location === false` OR if
 * `geofence_radius` is explicitly set to `<= 0`.
 */
export function isSessionGeofencingEnabled(
  session?: GeofenceSessionLike | null
): boolean {
  if (!session) return true;
  if (session.use_teacher_location === false) return false;
  if (
    typeof session.geofence_radius === "number" &&
    session.geofence_radius <= 0
  ) {
    return false;
  }
  return true;
}

/**
 * Builds URL query parameters for `/student-recognize` and `/ws/student-recognize`.
 * Omits location parameters cleanly when geofencing is disabled and location is null,
 * while always including `device_fp` when provided.
 */
export function buildStudentRecognizeQuery(
  location?: StudentLocationLike | null,
  deviceFp?: string | null
): string {
  const params = new URLSearchParams();
  if (location) {
    params.set("student_lat", location.lat.toString());
    params.set("student_lon", location.lon.toString());
    if (typeof location.accuracy === "number" && !Number.isNaN(location.accuracy)) {
      params.set("student_accuracy", String(location.accuracy));
    }
  }
  if (deviceFp && deviceFp.trim()) {
    params.set("device_fp", deviceFp.trim());
  }
  return params.toString();
}
