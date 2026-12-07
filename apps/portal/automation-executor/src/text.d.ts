/**
 * Wrangler's Text module rule turns the generated CodeMode runtime into a
 * string. This declaration keeps `tsc --noEmit` honest without teaching it how
 * to read a 1.3 MB generated interpreter bundle.
 */
declare module '*.txt' {
  const text: string;
  export default text;
}
