import test from "node:test";
import assert from "node:assert/strict";
import {
  isSessionGeofencingEnabled,
  buildStudentRecognizeQuery,
} from "../src/lib/geofence";

test("geofencing is enabled when use_teacher_location is true and radius > 0", () => {
  assert.equal(
    isSessionGeofencingEnabled({ use_teacher_location: true, geofence_radius: 50 }),
    true
  );
  assert.equal(
    isSessionGeofencingEnabled({ use_teacher_location: true, geofence_radius: 15 }),
    true
  );
});

test("geofencing is disabled when use_teacher_location is false", () => {
  assert.equal(
    isSessionGeofencingEnabled({ use_teacher_location: false, geofence_radius: 50 }),
    false
  );
  assert.equal(
    isSessionGeofencingEnabled({ use_teacher_location: false, geofence_radius: 0 }),
    false
  );
});

test("geofencing is disabled when geofence_radius is 0 or negative", () => {
  assert.equal(
    isSessionGeofencingEnabled({ use_teacher_location: true, geofence_radius: 0 }),
    false
  );
  assert.equal(
    isSessionGeofencingEnabled({ geofence_radius: 0 }),
    false
  );
});

test("geofencing defaults to enabled when session is undefined or fields omitted", () => {
  assert.equal(isSessionGeofencingEnabled(null), true);
  assert.equal(isSessionGeofencingEnabled(undefined), true);
  assert.equal(isSessionGeofencingEnabled({}), true);
});

test("buildStudentRecognizeQuery omits coordinates when location is null", () => {
  assert.equal(buildStudentRecognizeQuery(null), "");
  assert.equal(buildStudentRecognizeQuery(undefined), "");
});

test("buildStudentRecognizeQuery serializes coordinates and accuracy when provided", () => {
  assert.equal(
    buildStudentRecognizeQuery({ lat: 19.12345, lon: 72.98765 }),
    "student_lat=19.12345&student_lon=72.98765"
  );
  assert.equal(
    buildStudentRecognizeQuery({ lat: 19.12345, lon: 72.98765, accuracy: 12 }),
    "student_lat=19.12345&student_lon=72.98765&student_accuracy=12"
  );
});
