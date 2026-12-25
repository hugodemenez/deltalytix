'use client';

import { useI18n } from '@/locales/landing-client';
import { WithdrawalForm } from './withdrawal-form';

export default function WithdrawalPage() {
  const t = useI18n();

  return (
    <div className="container mx-auto max-w-xl px-4 py-8">
      <h1 className="mb-4 text-3xl font-bold">{t('terms.withdrawalFunction.title')}</h1>
      <p className="mb-6 text-sm leading-relaxed text-muted-foreground">
        {t('terms.withdrawalFunction.description')}
      </p>
      <WithdrawalForm />
    </div>
  );
}
