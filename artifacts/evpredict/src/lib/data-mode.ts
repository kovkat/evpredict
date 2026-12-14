// Station status comes from the status simulator until an operator feed is connected.
import type { DataMode } from "@workspace/energy";

export const DATA_MODE: DataMode = "simulation";
export const useDataMode = (): DataMode => DATA_MODE;
