/** What became of one item, by the name the player knows it by. `problem` says why it was not done. */
export type BulkResult = { name: string; problem?: string }

/** The progress of work on several items, one at a time. */
export type BulkProgress<Result extends BulkResult = BulkResult> = { total: number; results: Result[]; done: boolean }

export const isBusy = (progress: BulkProgress | null) => progress !== null && !progress.done

/** The item being worked on, such as "2 of 5". */
export const describePosition = ({ results, total }: BulkProgress) => `${Math.min(results.length + 1, total)} of ${total}`

export const problemsOf = (progress: BulkProgress | null) => progress?.results.filter((result) => result.problem) ?? []
