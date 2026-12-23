import { MCP_INSTRUCTIONS, mcpInstructions, mcpServerName } from '../instructions';

describe('the deployment of an MCP connection', () => {
    it('leaves the name and the instructions as they are on production', () => {
        expect(mcpServerName('production')).toBe('opencouncil');
        expect(mcpInstructions('production')).toBe(MCP_INSTRUCTIONS);
    });

    it.each(['staging', 'preview', 'development'] as const)('names the %s deployment in the server name and first in the instructions', deploymentEnv => {
        expect(mcpServerName(deploymentEnv)).toBe(`opencouncil-${deploymentEnv}`);
        const instructions = mcpInstructions(deploymentEnv);
        expect(instructions.startsWith(
            `This server is the ${deploymentEnv} deployment of OpenCouncil. Its data and its writes can be real. Name the deployment when you report what you read or changed.`
        )).toBe(true);
        expect(instructions.endsWith(MCP_INSTRUCTIONS)).toBe(true);
    });

    it.each(['staging', 'preview', 'development'] as const)('does not tell an assistant on %s that its data is not real, which its configuration decides', deploymentEnv => {
        expect(mcpInstructions(deploymentEnv)).not.toMatch(/not the production|test data|changes nothing/);
    });
});

describe('the kinds of authority in the instructions (#994)', () => {
    it('says that a city is a municipality or a region, and that a region is not a municipality', () => {
        expect(MCP_INSTRUCTIONS).toContain('a municipality or a region');
        expect(MCP_INSTRUCTIONS).toContain('never call a region a municipality (δήμος)');
    });

    it('names the filter that keeps one kind', () => {
        expect(MCP_INSTRUCTIONS).toContain('`authorityTypes`');
    });
});
