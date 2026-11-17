/** d3-force-3d ships no types; it is d3-force with a third dimension. Only what the map uses. */
declare module 'd3-force-3d' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Any = any;
  export interface Simulation {
    tick(n?: number): Simulation;
    stop(): Simulation;
    alpha(): number;
    alpha(a: number): Simulation;
    alphaMin(a: number): Simulation;
    alphaDecay(a: number): Simulation;
    randomSource?(fn: () => number): Simulation;
    force(name: string, force: Any): Simulation;
  }
  export function forceSimulation(nodes: Any[], numDimensions?: 1 | 2 | 3): Simulation;
  export function forceLink(links: Any[]): Any;
  export function forceManyBody(): Any;
  export function forceCollide(): Any;
  export function forceX(x?: number | ((d: Any) => number)): Any;
  export function forceY(y?: number | ((d: Any) => number)): Any;
  export function forceZ(z?: number | ((d: Any) => number)): Any;
}
