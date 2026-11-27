'use client'
import Link from 'next/link'
import { Badge, Button, IconButton } from '@mui/material'
import NotificationsOutlined from '@mui/icons-material/NotificationsOutlined'
import { useNotificationCount } from './NotificationCountProvider'
import { useTranslations } from '@/i18n/LocaleProvider'

export function NotificationIndicator({ compact = false }: { compact?: boolean }) {
  const t = useTranslations('notifications')
  const count = useNotificationCount()
  if (compact) return <IconButton component={Link} href="/notifications" aria-label={`${t('title')}: ${count === null ? t('countUnavailable') : count}`}><Badge badgeContent={count ?? '?'} color="primary"><NotificationsOutlined /></Badge></IconButton>
  return <Button component={Link} href="/notifications" aria-label={`${t('title')}: ${count === null ? t('countUnavailable') : count}`}>
    <Badge badgeContent={count ?? '?'} color="primary" sx={{ '& .MuiBadge-badge': { right: -8 } }}>{t('title')}</Badge>
  </Button>
}
