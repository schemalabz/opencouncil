import { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { NotificationSignup } from "@/components/notifications/signup/NotificationSignup";
import { getCurrentUser } from "@/lib/auth";
import { googleSignInAvailable } from "@/lib/auth/googleSignIn";
import { getAdministrativeBodiesWithPublicMeetingsCached, getCityCached } from "@/lib/cache";
import { getCity } from "@/lib/db/cities";
import { getNotificationRegionOf } from "@/lib/db/cityRegion";
import { getSignupPreference } from "@/lib/db/signup";
import { getRequestedSubject } from "@/lib/db/subjectInterest";
import { getTopics } from "@/lib/db/topics";
import { getRealm } from "@/lib/realm.server";
import { authorityKey } from "@/lib/utils/authority";
import { withCanonicalUrl } from "@/lib/utils/hreflang";
import { bodyOffersFollow } from "@/lib/utils/bodyTier";
import { firstSearchParam } from "@/lib/utils/searchParams";
import { buildOgImageUrl } from "@/lib/og/locale";
import { signupOpenGraph } from "@/lib/og/signupMetadata";

export async function generateMetadata(props: { params: Promise<{ cityId: string; locale: string }> }): Promise<Metadata> {
    const { cityId, locale } = await props.params;
    const [city, t] = await Promise.all([getCityCached(cityId), getTranslations("notificationSignup")]);

    if (!city) {
        notFound();
    }

    const title = t("metaTitle");
    const description = t(authorityKey("metaDescription", city));
    return withCanonicalUrl(`/${cityId}/notifications`, {
        title,
        description,
        ...signupOpenGraph(locale, title, description, buildOgImageUrl(locale, { pageType: "notifications", cityId })),
    });
}

interface PageProps {
    params: Promise<{ cityId: string }>;
    /**
     * `q` is the search the picker row came from, so «Αλλαγή» can return to it.
     * `body` is the secondary body whose page linked here: it starts ticked.
     * `subject` is the subject whose page linked here (#280): its topic and
     * its place start picked.
     */
    searchParams: Promise<{ step?: string; q?: string | string[]; body?: string | string[]; subject?: string | string[] }>;
}

/**
 * The signup for one municipality: step 1 explains, step 2 asks what
 * matters, step 3 asks where to write. `?step=2` is where the municipality
 * picker on /notifications lands — its readers have just read the explainer.
 * Notis is not asked here: the page shows at once, and the signup asks in
 * the background for step 3.
 */
export default async function NotificationSignupPage(props: PageProps) {
    const [{ cityId }, { step, q, body: bodyParam, subject: subjectParam }] = await Promise.all([props.params, props.searchParams]);
    const [city, realm, user, requestHeaders, publicBodies] = await Promise.all([
        getCity(cityId, { includeGeometry: true }),
        getRealm(),
        getCurrentUser(),
        headers(),
        getAdministrativeBodiesWithPublicMeetingsCached(cityId),
    ]);

    if (!city) {
        notFound();
    }
    // A secondary body with a public meeting and its updates on is offered
    // behind a tick (#829); its page links here by the same rule
    // (bodyOffersFollow). A municipality that does not support notifications
    // still offers these bodies: their admin switched them on without the
    // municipality, and the signup is the readers' only way to them. The page
    // then shows the bodies alone. With no such body and nothing followed,
    // the reader is sent to the petition.
    const scope = city.supportsNotifications ? 'city' : 'bodies';
    // Every body of publicBodies has released a meeting.
    const offered = publicBodies.filter(body => bodyOffersFollow(body, { hasReleasedMeeting: true }));

    const requestedSubjectId = firstSearchParam(subjectParam);
    const [topics, existing, requestedSubject, region] = await Promise.all([
        getTopics(realm),
        user ? getSignupPreference(user.id, city.id) : null,
        // A signup for bodies alone picks no topics and no places.
        scope === 'city' && requestedSubjectId ? getRequestedSubject(city.id, requestedSubjectId) : null,
        // The region of the municipality, when readers can follow it (#994).
        // A signup for bodies alone has no places and no topics to give it.
        scope === 'city' ? getNotificationRegionOf(city.id) : null,
    ]);
    // A reader who follows the region already gets no offer: the save would
    // leave that preference as it is.
    const followsRegion = user && region ? (await getSignupPreference(user.id, region.id)) !== null : false;
    // A body the reader follows stays on offer while it has no public
    // meeting, or after its updates went off, so the reader can still untick
    // it; the page stays open for them for the same reason.
    const followed = existing?.bodies ?? [];
    if (scope === 'bodies' && offered.length === 0 && followed.length === 0) {
        redirect(`/${cityId}/petition`);
    }
    const bodies = new Map([...offered, ...followed].map(body => [body.id, body]));
    // Only a body on offer: a stale or foreign id ticks nothing.
    const requestedBodyId = firstSearchParam(bodyParam);
    const requestedBody = offered.find(body => body.id === requestedBodyId);

    return (
        <NotificationSignup
            city={city}
            scope={scope}
            topics={topics}
            secondaryBodies={[...bodies.values()]}
            region={followsRegion ? null : region}
            requestedBody={requestedBody}
            requestedSubject={requestedSubject}
            initialStep={step === "2" ? 2 : 1}
            pickerQuery={firstSearchParam(q)}
            existing={existing}
            account={
                user
                    ? { name: user.name ?? "", email: user.email, phone: user.phone ?? null, notifyByPhone: user.notifyByPhone }
                    : null
            }
            googleAvailable={googleSignInAvailable(requestHeaders)}
        />
    );
}
