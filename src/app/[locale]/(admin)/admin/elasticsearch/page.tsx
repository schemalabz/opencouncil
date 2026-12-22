import { withUserAuthorizedToEdit } from '@/lib/auth';
import ElasticsearchStatus from '@/components/admin/elasticsearch/Status';
import { Metadata } from 'next';
import { AdminPage, AdminPageHeader } from '@/components/admin/AdminPage';

export const metadata: Metadata = {
  title: 'Elasticsearch Status - OpenCouncil Admin',
  description: 'Monitor Elasticsearch sync status',
};

/**
 * Elasticsearch Status Admin Page
 * 
 * Provides monitoring of Elasticsearch sync status via pgsync
 */
export default async function ElasticsearchAdminPage() {
  // Ensure user has admin permissions
  await withUserAuthorizedToEdit({});
  
  return (
    <AdminPage>
      <AdminPageHeader
        title="Elasticsearch"
        description="Monitor Elasticsearch sync status. Data is synced automatically via pgsync."
      />
      <ElasticsearchStatus />
    </AdminPage>
  );
} 