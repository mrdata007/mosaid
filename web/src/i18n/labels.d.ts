// tools/i18n-labels.mjs: the first-load labels of the lazy app catalogues ({ ns: picked keys }).
declare module 'virtual:i18n-labels' {
  type Tree = { [key: string]: string | Tree };
  const labels: Record<string, Tree>;
  export default labels;
}

declare module 'virtual:i18n-labels-ar' {
  type Tree = { [key: string]: string | Tree };
  const labels: Record<string, Tree>;
  export default labels;
}
