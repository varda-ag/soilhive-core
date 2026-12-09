// How a refused User Request reaches the form that sent it: the response status (0 without one)
// and the problem body
export interface UserRequestError {
  status: number;
  body: unknown;
}

// The backend's own words for a refusal of the request (a 4xx). None for a server failure, whose
// words are the server's own, nor for a refusal without a response.
export const detailOf = (error: unknown): string | undefined => {
  const { status, body } = (error ?? {}) as Partial<UserRequestError>;
  if (status === undefined || status < 400 || status >= 500) {
    return undefined;
  }
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  return typeof detail === 'string' && detail !== '' ? detail : undefined;
};
