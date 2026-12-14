// The energy core runs in the browser too: the forecast still works without network
import { findVehicle, forecastTrip, recommendTrip, withStateOfHealth, type Forecast, type TripInput, type TripRecommendations } from "@workspace/energy";

export interface LocalForecastRequest {
  vehicleId: string; sohPct?: number; trip: TripInput; socStartPct: number; socArriveMinPct?: number;
  personalFactor?: number; historyRatios?: number[]; hybrid?: boolean; lang?: "uk" | "en";
}

export function forecastLocally(req: LocalForecastRequest): { forecast: Forecast; reco: TripRecommendations } | null {
  const model = findVehicle(req.vehicleId);
  if (!model) return null;
  const vehicle = req.sohPct ? withStateOfHealth(model.params, req.sohPct) : model.params;
  return { forecast: forecastTrip({ ...req, vehicle }), reco: recommendTrip({ ...req, vehicle }) };
}
