/** Log diagnostic codes/categories only. Driver messages can contain SQL and private guest data. */
export function safeDatabaseDiagnostics(error: unknown): {
  databaseErrorCode?: string;
  databaseErrorCategory?: string;
} {
  let databaseErrorCode: string | undefined;
  let databaseErrorCategory: string | undefined;
  const inspect = (value: unknown, key: string, depth: number): void => {
    if (depth > 6) return;
    if (typeof value === 'string') {
      if (/code|sqlstate/i.test(key) && /^[A-Z0-9]{5}$/.test(value) && !/^P[0-9]{4}$/.test(value))
        databaseErrorCode = value;
      if (
        /maxclients|too many (clients|connections)|remaining connection slots|pool.*exhaust/i.test(
          value,
        )
      )
        databaseErrorCategory = 'CONNECTION_CAPACITY';
      else if (
        !databaseErrorCategory &&
        /connection.*(closed|terminated|reset)|ECONNRESET/i.test(value)
      )
        databaseErrorCategory = 'CONNECTION_CLOSED';
      else if (!databaseErrorCategory && /timeout|timed out/i.test(value))
        databaseErrorCategory = 'DATABASE_TIMEOUT';
      return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const field of [
      'cause',
      'meta',
      'driverAdapterError',
      'message',
      'code',
      'originalCode',
      'originalMessage',
      'sqlState',
    ])
      if (field in record) inspect(record[field], field, depth + 1);
  };
  inspect(error, '', 0);
  return {
    ...(databaseErrorCode ? { databaseErrorCode } : {}),
    ...(databaseErrorCategory ? { databaseErrorCategory } : {}),
  };
}
