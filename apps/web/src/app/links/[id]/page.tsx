import { LinkStatsView } from '@/components/link-stats';

export const metadata = { title: 'Link stats · FastLink' };

export default async function LinkStatsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LinkStatsView id={id} />;
}
