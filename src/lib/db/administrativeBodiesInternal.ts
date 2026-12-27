// Server-only (NOT a "use server" action). A Server Action is an endpoint that
// any client with the action id can call. Keeping this write off that surface is
// what stops a client from writing a body's conventions around the checks of
// the admin form and the MCP tool.
import "server-only";
import { Prisma } from '@prisma/client';
import prisma from "./prisma";
import { withParsedConventions } from "@/lib/db/administrativeBodies";
import type { AdministrativeBodyWithSettings } from "@/lib/db/types";
import { getCurrentUser, withRight } from "@/lib/auth";
import type { DecisionConventions } from "@/lib/decisionConventions";
import { NotFoundError, notAuthorizedError } from "@/lib/api/errors";

/**
 * Store a body's conventions as confirmed by a person; provenance becomes
 * manual, which is what stops the derivation flagging every meeting of the
 * body. Checks no rights: `confirmedBy` is the user that the caller
 * authenticated, never a value from the request.
 */
export async function confirmDecisionConventionsDirect(id: string, conventions: DecisionConventions, confirmedBy: string): Promise<AdministrativeBodyWithSettings> {
    const value: DecisionConventions = {
        ...conventions,
        provenance: { ...conventions.provenance, source: 'manual', confirmedBy, confirmedAt: new Date().toISOString() },
    };
    return withParsedConventions(await prisma.administrativeBody.update({
        where: { id },
        data: { decisionConventions: value as unknown as Prisma.InputJsonValue },
    }));
}

/**
 * The person of the session confirms (or edits and confirms) a body's conventions.
 *
 * The route parses the record with the schema of its request. The author is
 * read from the session here, so no caller can supply it.
 */
export async function confirmDecisionConventions(id: string, conventions: DecisionConventions): Promise<AdministrativeBodyWithSettings> {
    const user = await getCurrentUser();
    if (!user) throw notAuthorizedError(false);
    const body = await prisma.administrativeBody.findUnique({ where: { id }, select: { cityId: true } });
    if (!body) throw new NotFoundError('Administrative body not found');
    await withRight('records.edit', { cityId: body.cityId, administrativeBodyId: id });
    return confirmDecisionConventionsDirect(id, conventions, user.id);
}
