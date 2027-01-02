import "server-only";

import prisma from '@/lib/db/prisma';
import { sendEmail } from '@/lib/email/resend';
import { renderReactEmailToHtml } from '@/lib/email/render';
import { WelcomeEmail } from '@/lib/email/templates/WelcomeEmail';
import { klitiki } from '@/lib/utils';

interface City {
    name: string;
    name_municipality: string;
}

/**
 * Send the welcome email when a reader signs up for notifications. The
 * WhatsApp side of the welcome is Notis's: its poller enrolls the reader on
 * the next tick and opens the thread with the intro shell.
 *
 * `region` is the region that the reader followed together with the
 * municipality `city` (#994): the one email names both.
 */
export async function sendWelcomeEmail(userId: string, city: City, region: City | null = null) {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId }
        });

        if (!user) {
            console.error('User not found for welcome email');
            return;
        }

        const userName = user.name ? klitiki(user.name) : 'φίλε μας';

        const welcomeEmailHtml = await renderReactEmailToHtml(
            WelcomeEmail({ userName, cityName: city.name_municipality, regionName: region?.name_municipality })
        );

        await sendEmail({
            from: 'notifications',
            to: user.email,
            subject: `Καλώς ήρθατε στο OpenCouncil - ${region ? `${city.name} και ${region.name}` : city.name}`,
            html: welcomeEmailHtml
        });
    } catch (error) {
        console.error('Error sending welcome email:', error);
        // Don't throw - the welcome email is nice-to-have, not critical
    }
}
