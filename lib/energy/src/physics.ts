// Longitudinal dynamics model of EV energy consumption
import { num, list } from "./params.ts";
export interface VehicleParams {
  massKg: number;          // vehicle mass with driver, kg
  cd: number;              // drag coefficient
  frontalAreaM2: number;   // frontal area, m2
  crr: number;             // rolling resistance coefficient
  drivetrainEff: number;   // drivetrain efficiency, battery to wheel
  regenEff: number;        // regen efficiency, wheel to battery
  auxBaseW: number;        // auxiliary load, W
  hvacWPerDeg: number;     // HVAC power per degree from comfort temperature, W/C
  usableKWh: number;       // usable capacity, kWh
  dcCurve?: readonly (readonly [number, number])[]; // DC charge curve [SoC %, kW]
}

export interface Segment {
  lengthM: number;   // segment length, m
  speedMs: number;   // mean speed, m/s
  gradePct: number;  // grade, %
  tempC: number;     // air temperature, C
  headWindMs?: number; // headwind, m/s
  accelMs2?: number; // mean positive acceleration, m/s2
  stopsPerKm?: number; // accelerations from standstill per km (PKE equivalent)
}

const G = num("g");
const T_COMFORT = num("comfortTemp");

export const airDensity = (tempC: number, pressurePa = num("airPressure")) =>
  pressurePa / (num("airGasConstant") * (tempC + 273.15));

/** Segment energy, Wh (negative = regen) */
export function segmentEnergyWh(p: VehicleParams, s: Segment) {
  const theta = Math.atan(s.gradePct / 100);
  const vRel = s.speedMs + (s.headWindMs ?? 0);
  const rho = airDensity(s.tempC);
  const fRoll = p.crr * p.massKg * G * Math.cos(theta);
  const fGrade = p.massKg * G * Math.sin(theta);
  const fAero = 0.5 * rho * p.cd * p.frontalAreaM2 * vRel * Math.abs(vRel);
  const fTotal = fRoll + fGrade + fAero;
  const wheelJ = fTotal * s.lengthM;
  let batteryJ = wheelJ >= 0 ? wheelJ / p.drivetrainEff : wheelJ * p.regenEff;
  // acceleration losses: kinetic energy, partly recovered
  const stops = (s.stopsPerKm ?? 0) * (s.lengthM / 1000);
  if (stops > 0) {
    const kinJ = 0.5 * p.massKg * s.speedMs ** 2;
    batteryJ += stops * (kinJ / p.drivetrainEff - kinJ * p.regenEff);
  }
  const timeS = s.lengthM / s.speedMs;
  const auxW = p.auxBaseW + p.hvacWPerDeg * Math.abs(s.tempC - T_COMFORT);
  batteryJ += auxW * timeS;
  return {
    energyWh: batteryJ / 3600,
    timeS,
    components: {
      rollWh: (fRoll * s.lengthM) / p.drivetrainEff / 3600,
      gradeWh: (fGrade * s.lengthM) / 3600,
      aeroWh: (fAero * s.lengthM) / p.drivetrainEff / 3600,
      auxWh: (auxW * timeS) / 3600,
    },
  };
}

/** Personal factor: exponentially weighted mean of actual / predicted */
export function updatePersonalFactor(k: number, actualWh: number, predictedWh: number, alpha = num("ewmaAlpha")) {
  if (predictedWh <= 0) return k;
  const [lo, hi] = list("ratioClip");
  const ratio = Math.min(Math.max(actualWh / predictedWh, lo), hi);
  return (1 - alpha) * k + alpha * ratio;
}
