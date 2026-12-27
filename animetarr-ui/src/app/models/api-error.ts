/** A failed request, as passed on by the ErrorInterceptor. */
export interface ApiError {
  status: number;
  message: string;
}
