/** Error envelope returned by every failing API call. */
export interface ApiErrorBody {
  error: { code: string; message: string };
}

/** Success envelope returned by every JSON API call. */
export interface ApiDataBody<T> {
  data: T;
}

export interface HealthResponse {
  ok: boolean;
  db: 'up' | 'down';
}
