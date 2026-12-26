import { Suspense } from 'react'
import { LocaleMetadata } from '@/i18n/LocaleMetadata'
import { RecoveryForm } from '@/features/auth/RecoveryForm'

export default function RecoveryPage() {
  return <><LocaleMetadata /><Suspense fallback={null}><RecoveryForm /></Suspense></>
}
