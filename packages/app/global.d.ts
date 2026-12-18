declare module "*.css";
declare module "*.png" {
  const src: number;
  export default src;
}
declare module "*.woff2" {
  const src: string;
  export default src;
}
