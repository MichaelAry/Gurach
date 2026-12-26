export const confirmationTokenPattern = /^[A-Za-z0-9_-]{43}$/

export function confirmationHeader(request: Request): Record<string, string> {
  const value = request.headers.get('x-gurach-confirm')
  return value && confirmationTokenPattern.test(value) ? { 'x-gurach-confirm': value } : {}
}
