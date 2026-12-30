// Prisma 7 reports a database error through the driver adapter, in
// `meta.driverAdapterError.cause`, with the constraint by its index name. The
// clients of the app and of Notis lift the code and the index name into
// `meta.code` and `meta.target` and drop the rest, which can quote a row (see
// `withoutArguments` in @opencouncil/ui/lib/prisma-errors). A plain client, as
// in a script or a test, keeps the shape of Prisma.

const UNIQUE_VIOLATION = '23505';

interface DriverAdapterCause {
    originalCode?: string;
    constraint?: { index?: string; fields?: string[] };
}

interface PrismaErrorShape {
    code?: string;
    meta?: {
        code?: string;
        target?: string[] | string;
        driverAdapterError?: { cause?: DriverAdapterCause };
    };
}

/**
 * The columns of a unique violation, or its index name when Postgres reports
 * only the name (the usual case through the pg adapter). Null when the error
 * is not a unique violation.
 */
function uniqueViolationTarget(error: unknown): string[] | null {
    const { code, meta } = (error ?? {}) as PrismaErrorShape;
    const cause = meta?.driverAdapterError?.cause;
    const isUnique = code === 'P2002' || (meta?.code ?? cause?.originalCode) === UNIQUE_VIOLATION;
    if (!isUnique) return null;
    if (meta?.target) return Array.isArray(meta.target) ? meta.target : [meta.target];
    if (cause?.constraint?.fields) return cause.constraint.fields;
    if (cause?.constraint?.index) return [cause.constraint.index];
    return [];
}

/**
 * Whether `error` is a unique violation (Postgres 23505) from a Prisma client
 * call (P2002) or a raw query (P2010). With `columns`, also whether the
 * violated constraint covers each of them. A default Prisma index name
 * (`Model_colA_colB_key`) names its columns, so a column matches either an
 * entry of the column list or a `_column_` segment of the index name.
 */
export function isUniqueViolation(error: unknown, columns: string[] = []): boolean {
    const target = uniqueViolationTarget(error);
    if (target === null) return false;
    return columns.every((column) => target.some((entry) => entry === column || entry.includes(`_${column}_`)));
}
