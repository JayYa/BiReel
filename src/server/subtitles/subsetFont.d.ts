declare module 'subset-font' {
  interface SubsetFontOptions {
    targetFormat?: 'sfnt' | 'woff' | 'woff2' | 'truetype';
    preserveNameIds?: number[];
    keepFeatures?: readonly string[];
    variationAxes?: {
      [axeName: string]: number | { min: number; max: number; default?: number };
    };
    noLayoutClosure?: boolean;
    glyphNames?: boolean;
    noHinting?: boolean;
    notdefOutline?: boolean;
    dropTables?: readonly string[];
    keepAllGlyphs?: boolean;
  }

  function subsetFont(buffer: Buffer, text: string, options?: SubsetFontOptions): Promise<Buffer>;
  export = subsetFont;
}
