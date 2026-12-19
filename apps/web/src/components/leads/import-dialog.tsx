'use client';

import * as React from 'react';
import { IMPORT_COLUMNS, LAWFUL_BASES, type ImportResult } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';

const MAX_BYTES = 2_000_000;

export function ImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (text: string) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<ImportResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setError(null);
      setResult(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const file = f.get('file');
    if (!(file instanceof File) || !file.size) return setError('Choose a CSV file.');
    if (file.size > MAX_BYTES) return setError('The file is over 2 MB. Split it and import the parts.');
    setBusy(true);
    setError(null);
    try {
      const res = await api<ImportResult>('/leads/import', {
        method: 'POST',
        json: {
          csv: await file.text(),
          sourceDescription: String(f.get('sourceDescription') ?? '').trim(),
          lawfulBasis: f.get('lawfulBasis'),
          ...(f.get('defaultCountry') ? { defaultCountry: String(f.get('defaultCountry')).toUpperCase() } : {}),
        },
      });
      if (res.rejected.length) setResult(res);
      else onDone(`Imported: ${res.created} new, ${res.updated} updated.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Import leads from CSV" description={`Header row with any of: ${IMPORT_COLUMNS.join(', ')}. Only "name" is required.`}>
      {result ? (
        <div className="grid gap-3">
          <Alert variant="success">
            {result.created} new and {result.updated} updated. {result.rejected.length} rows were skipped:
          </Alert>
          <ul className="max-h-60 overflow-y-auto rounded-md border p-2 text-sm">
            {result.rejected.map((r) => (
              <li key={r.row}>
                Row {r.row}: {r.reason}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button onClick={() => onDone(`Imported: ${result.created} new, ${result.updated} updated, ${result.rejected.length} skipped.`)}>Done</Button>
          </div>
        </div>
      ) : (
        <form className="grid gap-4" onSubmit={submit}>
          {error ? <Alert variant="error">{error}</Alert> : null}
          <Field label="CSV file" htmlFor="imp-file">
            <Input id="imp-file" name="file" type="file" accept=".csv,text/csv" required />
          </Field>
          <Field label="Where the rows came from" htmlFor="imp-source" hint="Kept on every lead as its record of source (GDPR).">
            <Input id="imp-source" name="sourceDescription" required minLength={3} maxLength={200} placeholder="e.g. Karachi trade fair 2026 exhibitor list" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Lawful basis" htmlFor="imp-basis">
              <Select id="imp-basis" name="lawfulBasis" defaultValue="legitimate_interest">
                {LAWFUL_BASES.map((b) => (
                  <option key={b} value={b}>
                    {b.replace('_', ' ')}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Default country" htmlFor="imp-country" hint="For phone numbers without +">
              <Input id="imp-country" name="defaultCountry" maxLength={2} placeholder="PK" className="uppercase" />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Importing…' : 'Import'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
