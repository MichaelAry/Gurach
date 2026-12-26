import { checkClientReadiness } from '@/lib/server/health'

export async function GET() {
  const ready = await checkClientReadiness()
  return Response.json(
    { status: ready ? 'ok' : 'unavailable' },
    { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  )
}
