import type { MixMove } from "./mix";
import type { Readings } from "./mix-report";

export const MAX_ROUNDS = 3;

export interface MixRound {
  moves: MixMove[];
  summary: string;
  before: Readings;
}
