// One-based page number. Coordinates are fractions of the displayed page,
// measured from its upper-left corner.
export interface TextBlock {
  page: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence?: number;
}

export interface Recognition {
  text: string;
  blocks: TextBlock[];
}
