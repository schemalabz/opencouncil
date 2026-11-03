import { notFound } from 'next/navigation';
import { getCurrentUser, hasRight } from '@/lib/auth';
import { MeetingDecisionsPage } from '@/components/meetings/decisions/MeetingDecisionsPage';
import { getMeetingBodySettings } from '@/lib/db/administrativeBodies';
import { getReadinessFacts } from '@/lib/db/documentSends';
import { shownDocumentState } from '@/lib/documents/status';

// The route is a sibling of the public meeting tabs so a future public
// decisions view can relax the gate without moving the URL.
export default async function DecisionsPage(props: { params: Promise<{ cityId: string; meetingId: string }> }) {
    const { cityId, meetingId } = await props.params;
    const canRead = await hasRight('records.read', { cityId, councilMeetingId: meetingId });
    if (!canRead) notFound();
    // The destructive extraction actions and the audit controls follow the
    // `admin` right on the city, the same right their routes check.
    const [cityAdmin, user, bodySettings, readinessFacts] = await Promise.all([
        hasRight('admin', { cityId }),
        getCurrentUser(),
        getMeetingBodySettings(cityId, meetingId),
        getReadinessFacts(cityId, meetingId),
    ]);
    // The minutes line shows only for a body that sends its minutes (#874)
    const minutesSend = readinessFacts && shownDocumentState(readinessFacts, 'minutes', new Date());
    // A send by hand stays a superadmin's.
    return (
        <MeetingDecisionsPage
            cityAdmin={cityAdmin}
            canSendDocuments={user?.isSuperAdmin ?? false}
            bodySettings={bodySettings}
            minutesSend={minutesSend}
        />
    );
}
