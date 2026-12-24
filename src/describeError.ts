export function describeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  if (typeof error === 'string') return { message: error, stack: undefined }
  try {
    return { message: JSON.stringify(error), stack: undefined }
  } catch {
    return { message: String(error), stack: undefined }
  }
}
