// D89 deep link from the "Location is off" notification (toyamfield://duty-alert, built with
// Linking.createURL('duty-alert') and handed to the native service). Opens the duty alert over the case list.
import { Redirect } from 'expo-router';
import { useEffect } from 'react';
import { useDuty } from '../src/ui/DutyProvider';

export default function DutyAlert() {
  const { openAlert } = useDuty();
  useEffect(() => { openAlert(); }, [openAlert]);
  return <Redirect href="/" />;
}
