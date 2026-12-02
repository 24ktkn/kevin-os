import { redirect } from 'next/navigation';

export default function AnkiRedirectPage() {
  redirect('/school?tab=anki');
}
