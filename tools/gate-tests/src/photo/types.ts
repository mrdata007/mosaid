/** One item in the client's material catalog. */
export interface CatalogItem {
  code: string;
  name_fr: string;
  unit: string;
}

/** One material line: an item, how many, and in which unit. */
export interface MaterialLine {
  item_code: string;
  quantity: number;
  unit: string;
}

/** Ground truth for one photo. */
export interface PhotoTruth {
  photo: string;
  lines: MaterialLine[];
}

/** Score of one photo's reading against its truth. All counts are over truth lines except extraLines. */
export interface PhotoScore {
  truthLines: number;
  itemsFound: number;
  qtyExact: number;
  qtyWithin10pct: number;
  unitMismatch: number;
  extraLines: number;
}

/** Summary over many photos. Rates are 0–1 over all truth lines. */
export interface Summary {
  photos: number;
  itemRate: number;
  qtyExactRate: number;
  qtyWithin10Rate: number;
  unitMismatch: number;
  extraLines: number;
}
