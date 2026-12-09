// D80: a delete the server refused for good (file not found among the operator's files, withdrawn) is said once, on
// whatever screen is open, then dropped from the queue: the file is back in the thread on the next render.
import { useEffect, useRef } from 'react';
import { useDeletes } from '../deletes/useDeletes';
import { deleteRefusedText } from '../ui-logic/fileDelete';
import { useSnackbar } from './Snackbar';

export function DeleteRefusals() {
  const { queue, snapshot } = useDeletes();
  const snackbar = useSnackbar();
  const told = useRef(new Set<string>());
  useEffect(() => {
    if (!queue) return;
    for (const d of snapshot.deletes) {
      if (d.state !== 'refused' || told.current.has(d.client_request_id)) continue;
      told.current.add(d.client_request_id);
      snackbar.show({ message: deleteRefusedText(d.refused_code), kind: 'warning' });
      void queue.acknowledge(d.client_request_id);
    }
  }, [queue, snapshot.deletes, snackbar]);
  return null;
}
