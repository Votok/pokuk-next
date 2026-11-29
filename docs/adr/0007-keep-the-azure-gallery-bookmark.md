# Keep the Azure gallery bookmark on App Service F1

The maintainer approved retaining `https://pokuk.azurewebsites.net/` as a
personal bookmark after the Next.js reader and TypeScript writer handoffs.
Keep the existing Windows App Service and scale its plan to Free F1 after
verifying the redirect on B1. Remove the two retired custom hostnames from
App Service. The Azure-managed hostname includes HTTPS on F1.
[Cleanup approval and acceptance checks](https://github.com/Votok/pokuk-next/issues/37)

Use IIS URL Rewrite to return an uncached HTTP 302 to the stable Next.js
homepage. Discard the incoming query string and return 404 for other paths.
Keep the deployed legacy files available for recovery. Save the active
configuration privately and replace only the root IIS configuration.
[Redirect configuration](../../deploy/azure-bookmark/web.config)

Before replacing the legacy reader, rehearse Container Apps revision
rollback at the stable URL. Retain the current and previous working
revisions, their registry digests and their Azure configuration. Both
deployment workflows, the catalog, original photos and generated
previews retain their existing Azure resources and access.

F1 is intended for the personal bookmark and has a shared compute quota
and no SLA. It removes about €27.45 per 30 days in App Service compute
charges at the subscription rate observed before cutover.
[App Service tier pricing and limits](https://azure.microsoft.com/en-us/pricing/details/app-service/windows/)
