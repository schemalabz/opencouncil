import { Metadata } from 'next';
import { DocumentLayout } from '@prisma/client';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { listDocumentTemplates, listPreviewCities } from '@/lib/db/documentTemplates';
import { blockCatalog } from '@/lib/documents/catalog';
import { DOCUMENT_KINDS } from '@/lib/documents/settings';
import { BUILT_IN_TEMPLATES } from '@/lib/documents/templates';
import { DocumentTemplatesPage } from '@/components/admin/document-templates/document-templates-page';

export const metadata: Metadata = {
    title: 'Document templates - OpenCouncil Admin',
    description: 'The documents that a body receives, as lists of blocks',
};

export const dynamic = 'force-dynamic';

export default async function DocumentTemplatesAdminPage() {
    await withUserAuthorizedToEdit({});
    const [templates, cities] = await Promise.all([listDocumentTemplates(), listPreviewCities()]);
    return (
        <DocumentTemplatesPage
            templates={templates}
            builtIn={DOCUMENT_KINDS.map(kind => ({ kind, template: BUILT_IN_TEMPLATES[kind] }))}
            catalog={blockCatalog()}
            layouts={Object.values(DocumentLayout)}
            cities={cities}
        />
    );
}
