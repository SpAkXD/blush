export declare function globList(text: unknown): RegExp[]
export declare function words(command: unknown): string[]
export declare function isSecretPath(path: unknown, extra?: RegExp[]): boolean
export declare function secretCommand(command: unknown, extra?: RegExp[]): string | undefined
export declare function branchOf(headText: unknown): string | undefined
export declare function branchCommand(command: unknown, branch: string | undefined, protectedList: RegExp[]): string | undefined
export declare function wastefulPath(path: unknown): string | undefined
export declare function insideFence(path: unknown, fence: unknown): boolean
export declare function resolveFence(arg: unknown, root: unknown): string
export declare function changeOf(tool: string, input: Record<string, unknown>): { file: unknown; lines: number } | undefined
export declare function overBudget(turn: { files: Set<string>; lines: number }, change: { file: unknown; lines: number }, budget: { files: number; lines: number }): string | undefined
