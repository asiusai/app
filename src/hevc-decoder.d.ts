declare module '*hevc-decode.js' {
  const createDecoder: (options: { locateFile: (path: string) => string }) => Promise<unknown>
  export default createDecoder
}
