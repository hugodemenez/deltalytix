import { NextResponse } from "next/server"
import { getResendClient } from '@/lib/resend'
import { jsonError } from '@/lib/api/json-error'
import { prisma } from '@/lib/prisma'
import WelcomeEmail, { renderWelcomeEmailText, WELCOME_VIDEO_IDS } from '@/components/emails/welcome'
import { getLatestVideoFromPlaylist } from "@/app/[locale]/admin/actions/youtube"

export async function POST(req: Request) {
  const fifteenMinutesFromNow = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  try {
    const payload = await req.json()

    // Only process new user insertions
    if (payload.type !== 'INSERT') {
      return NextResponse.json(
        { message: 'Ignored event type' },
        { status: 200 }
      )
    }

    // Without RESEND_API_KEY no welcome email can be sent, so stop before the
    // newsletter upsert (this webhook is unauthenticated) and answer 503 so the
    // sender can replay the signup once the key is configured. The client used to
    // be created at module load, which failed the whole route when the key was unset.
    const resend = getResendClient()
    if (!resend) {
      return jsonError({
        code: 'internal_error',
        status: 503,
        message: 'Welcome email was not sent: RESEND_API_KEY is not configured.',
        hint: 'Set RESEND_API_KEY in the deployment environment, then replay the signup webhook.',
        request: req,
      })
    }

    const { record } = payload
    console.log(record)

    // Identify user based on email

    // Get the user's first name or use default
    const fullName = record.raw_user_meta_data?.name || record.raw_user_meta_data?.full_name || ''
    const firstName = fullName.split(' ')[0] || 'trader'
    const lastName = fullName.split(' ')[1] || ''

    // Add email to newsletter list
    await prisma.newsletter.upsert({
      where: { email: record.email },
      update: { isActive: true },
      create: {
        email: record.email,
        firstName: firstName,
        lastName: lastName,
        isActive: true
      }
    })

    const unsubscribeUrl = `https://deltalytix.app/api/email/unsubscribe?email=${encodeURIComponent(record.email)}`

    // Check user language preference from database
    const user = await prisma.user.findUnique({
      where: { email: record.email }
    })
    const userLanguage = user?.language || 'en'
    const locale = userLanguage === 'fr' ? 'fr' : 'en'
    const youtubeId = locale === 'fr'
      ? await getLatestVideoFromPlaylist() || WELCOME_VIDEO_IDS.fr
      : WELCOME_VIDEO_IDS.en

    // Use react prop instead of rendering to HTML
    const { data, error } = await resend.emails.send({
      from: 'Deltalytix <welcome@eu.updates.deltalytix.app>',
      to: record.email,
      subject: userLanguage === 'fr' ? 'Bienvenue sur Deltalytix' : 'Welcome to Deltalytix',
      react: WelcomeEmail({ firstName, email: record.email, language: userLanguage, youtubeId }),
      text: renderWelcomeEmailText({ firstName, email: record.email, language: userLanguage, youtubeId }),
      replyTo: 'hugo.demenez@deltalytix.app',
      headers: {
        'List-Unsubscribe': `<${unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
      },
      scheduledAt: fifteenMinutesFromNow
    })

    if (error) {
      console.error('Email error:', error)
      return NextResponse.json(
        { error: 'Failed to send welcome email' },
        { status: 500 }
      )
    }

    return NextResponse.json(
      { message: 'Successfully processed webhook and sent welcome email', data },
      { status: 200 }
    )

  } catch (error) {
    console.error('Webhook error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
