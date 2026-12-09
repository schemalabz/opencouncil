import * as React from 'react';
import { Section, Heading, Text, Button, Link } from '@react-email/components';
import { BaseTemplate } from '../components/BaseTemplate';
import { backOfficeLink } from '../components/BackOfficeEmail';
import { klitiki } from '@/lib/utils';

// Only superadmins receive this email, and they are the OpenCouncil team, so
// it is in Greek whatever the realm of the meeting's city.

export const reviewAssignedSubject = (meetingLabel: string, cityName: string) =>
    `Νέος έλεγχος: ${meetingLabel}, ${cityName}`;

interface ReviewAssignedEmailProps {
    reviewerName: string;
    assignedBy: string | null;
    meetingLabel: string;
    /** The official name of the city, such as "Δήμος Χανίων" or "Περιφέρεια Αττικής". */
    authorityName: string;
    transcriptUrl: string;
    reviewsUrl: string;
}

export const ReviewAssignedEmail = ({
    reviewerName,
    assignedBy,
    meetingLabel,
    authorityName,
    transcriptUrl,
    reviewsUrl,
}: ReviewAssignedEmailProps): React.ReactElement => {
    const text = { color: '#4b5563', fontSize: '16px', lineHeight: '24px', margin: '16px 0' };

    return (
        <BaseTemplate previewText={`Νέος έλεγχος: ${meetingLabel}`}>
            <Section>
                <Text style={text}>Γεια σας {klitiki(reviewerName)},</Text>
                <Text style={text}>
                    {assignedBy
                        ? `${assignedBy} σας ανέθεσε τον έλεγχο της απομαγνητοφώνησης αυτής της συνεδρίασης:`
                        : 'Σας ανατέθηκε ο έλεγχος της απομαγνητοφώνησης αυτής της συνεδρίασης:'}
                </Text>
            </Section>

            <Section style={{ backgroundColor: '#f9fafb', borderRadius: '8px', padding: '16px 24px', margin: '16px 0' }}>
                <Heading as="h2" style={{ color: '#1f2937', fontSize: '18px', fontWeight: '600', margin: '0 0 8px' }}>
                    {meetingLabel}
                </Heading>
                <Text style={{ color: '#6b7280', fontSize: '14px', margin: '0' }}>{authorityName}</Text>
            </Section>

            <Section style={{ textAlign: 'center' }}>
                <Button
                    href={transcriptUrl}
                    style={{
                        backgroundColor: '#2563eb',
                        borderRadius: '6px',
                        color: '#ffffff',
                        display: 'inline-block',
                        fontSize: '16px',
                        fontWeight: '600',
                        padding: '12px 32px',
                        textDecoration: 'none',
                        margin: '16px 0',
                    }}
                >
                    Ανοίξτε την απομαγνητοφώνηση
                </Button>
                <Text style={{ fontSize: '14px', margin: '8px 0' }}>
                    <Link href={reviewsUrl} style={backOfficeLink}>Όλοι οι έλεγχοι</Link>
                </Text>
            </Section>
        </BaseTemplate>
    );
};
