// Plain CommonJS: telemetry.cjs and stall-watchdog-worker.cjs require it before
// Next starts. Both send log records to the same place, as the same service, so
// that PostHog shows the records of one instance together.

const { hostname } = require('node:os');
const { defaultDeploymentEnv } = require('./deploymentEnv.cjs');
const { POSTHOG_EU_INGEST } = require('./posthogHosts.cjs');

/** The OTLP logs endpoint and the resource attributes of this process. */
function logsTarget() {
    const env = process.env;
    const deploymentEnv = env.DEPLOYMENT_ENV ?? defaultDeploymentEnv(env.NODE_ENV);
    // OpenTelemetry's standard variable: the Notis `start` script sets `notis`.
    const serviceName = env.OTEL_SERVICE_NAME || 'opencouncil';
    return {
        url: env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT || `${POSTHOG_EU_INGEST}/i/v1/logs`,
        serviceName,
        deploymentEnv,
        resourceAttributes: {
            'service.name': serviceName,
            'deployment.environment.name': deploymentEnv,
            // The container's hostname: tells apart the lines of two instances, or of an
            // instance and its replacement during a deploy.
            'service.instance.id': hostname(),
            // The commit of the build, as /api/health reports it: lets PostHog compare
            // the logs before and after a deploy.
            ...(env.NEXT_PUBLIC_BUILD_COMMIT_SHA && { 'service.version': env.NEXT_PUBLIC_BUILD_COMMIT_SHA }),
        },
    };
}

module.exports = { logsTarget };
