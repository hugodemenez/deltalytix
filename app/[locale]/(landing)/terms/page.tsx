'use client';

import React from 'react';
import Link from 'next/link';
import { useI18n } from '@/locales/landing-client';
import { TERMS_VERSION } from '@/lib/checkout-consent';

export default function TermsOfService() {
  const t = useI18n();

  return (
    <div className="container mx-auto px-4 py-8">
      <h1 className="text-3xl font-bold mb-6">{t('terms.title')}</h1>
      
      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.companyInfo.title')}</h2>
        <p>{t('terms.sections.companyInfo.content')}</p>
        <p>{t('terms.sections.companyInfo.contact')}<a href="mailto:contact@deltalytix.app">contact@deltalytix.app</a></p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.services.title')}</h2>
        <p>{t('terms.sections.services.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.userAccounts.title')}</h2>
        <p>{t('terms.sections.userAccounts.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.subscriptionPayments.title')}</h2>
        <p>{t('terms.sections.subscriptionPayments.content')}</p>
        
        <h3 className="text-lg font-semibold mt-4 mb-2">{t('terms.sections.subscriptionPayments.storageClarification')}</h3>
        <p className="mb-3">{t('terms.sections.subscriptionPayments.fairUse')}</p>
        
        <h3 className="text-lg font-semibold mt-4 mb-2">{t('terms.sections.subscriptionPayments.lifetimePlan.title')}</h3>
        <p>{t('terms.sections.subscriptionPayments.lifetimePlan.description')}</p>
        <ul className="list-disc ml-6 mt-2 space-y-1">
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition1')}</li>
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition2')}</li>
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition3')}</li>
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition4')}</li>
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition5')}</li>
          <li>{t('terms.sections.subscriptionPayments.lifetimePlan.condition6')}</li>
        </ul>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.renewalCancellation.title')}</h2>
        <p>{t('terms.sections.renewalCancellation.renewal')}</p>
        <p className="mt-2">{t('terms.sections.renewalCancellation.cancellation')}</p>
        <p className="mt-2">{t('terms.sections.renewalCancellation.reminder')}</p>
        <h3 className="text-lg font-semibold mt-4 mb-2">{t('terms.sections.renewalCancellation.statutoryTitle')}</h3>
        <div lang="fr" className="space-y-2 rounded-sm border p-4 text-sm">
          <p><strong>Article L215-1.</strong> {t('terms.sections.renewalCancellation.l2151')}</p>
          <p><strong>Article L215-2.</strong> {t('terms.sections.renewalCancellation.l2152')}</p>
          <p><strong>Article L215-3.</strong> {t('terms.sections.renewalCancellation.l2153')}</p>
          <p><strong>Article L241-3.</strong> {t('terms.sections.renewalCancellation.l2413')}</p>
        </div>
      </section>

      <section id="withdrawal" className="mb-6 scroll-mt-24">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.withdrawal.title')}</h2>
        <p>{t('terms.sections.withdrawal.intro')}</p>
        <p className="mt-2">{t('terms.sections.withdrawal.immediateAccess')}</p>
        <p className="mt-2">{t('terms.sections.withdrawal.services')}</p>
        <p className="mt-2">{t('terms.sections.withdrawal.howTo')}</p>
        <p className="mt-2">
          <Link href="/withdrawal" className="font-medium underline underline-offset-2">
            {t('terms.sections.withdrawal.onlineFunction')}
          </Link>
        </p>
        <p className="mt-2">{t('terms.sections.withdrawal.refund')}</p>
        <h3 className="text-lg font-semibold mt-4 mb-2">{t('terms.sections.withdrawal.modelForm.title')}</h3>
        <blockquote className="border-l-2 pl-4 italic">{t('terms.sections.withdrawal.modelForm.content')}</blockquote>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.conformity.title')}</h2>
        <p>{t('terms.sections.conformity.content')}</p>
        <div className="mt-3 rounded-sm border-2 p-4 text-sm">
          <p>{t('terms.sections.conformity.notice')}</p>
          {t('terms.sections.conformity.noticeOriginal') ? (
            <p lang="fr" className="mt-3 border-t pt-3 text-xs">{t('terms.sections.conformity.noticeOriginal')}</p>
          ) : null}
        </div>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.intellectualProperty.title')}</h2>
        <p>{t('terms.sections.intellectualProperty.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.dataProtection.title')}</h2>
        <p>{t('terms.sections.dataProtection.content')}</p>
        <p className="mt-2">{t('terms.sections.dataProtection.dataExport')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.liability.title')}</h2>
        <p>{t('terms.sections.liability.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.termination.title')}</h2>
        <p>{t('terms.sections.termination.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.serviceAvailability.title')}</h2>
        <p>{t('terms.sections.serviceAvailability.description')}</p>
        <ul className="list-disc ml-6 mt-2 space-y-1">
          <li>{t('terms.sections.serviceAvailability.condition1')}</li>
          <li>{t('terms.sections.serviceAvailability.condition2')}</li>
          <li>{t('terms.sections.serviceAvailability.condition3')}</li>
        </ul>
        <p className="mt-2">{t('terms.sections.serviceAvailability.notice')}</p>
        <p className="mt-2">{t('terms.sections.serviceAvailability.consumerChanges')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.disputes.title')}</h2>
        <p>{t('terms.sections.disputes.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.governingLaw.title')}</h2>
        <p>{t('terms.sections.governingLaw.content')}</p>
      </section>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold mb-3">{t('terms.sections.changesTerms.title')}</h2>
        <p>{t('terms.sections.changesTerms.content')}</p>
      </section>

      <p className="mt-8 text-sm">{t('terms.lastUpdated')}{TERMS_VERSION}</p>
    </div>
  );
}