# Keep one live gallery replica warm

Keep one live Next.js replica running on Container Apps Consumption to
remove the container cold start from the first page request. Keep the
existing 0.25 vCPU and 0.5 GiB replica size. Set the live revision's minimum
and maximum to one and let the development gallery continue to scale to
zero. [Maintainer approval and acceptance checks](https://github.com/Votok/pokuk-next/issues/38)

The expected steady state is one warm revision. The live deployment job
keeps the serving revision available while checking the replacement
directly. After it verifies the new stable route, it deactivates superseded
warm revisions. If promotion fails, it verifies the restored route before
deactivating the candidate. Inactive revisions retain their configuration
for rollback. To recover manually, activate the chosen revision, route
traffic to it, verify it, and then deactivate the other warm revisions.
[Container Apps revision management](https://learn.microsoft.com/en-us/azure/container-apps/revisions)

At the West Europe retail rates checked for this change, one replica costs
about €5.62–€7.78 per 30 days at the idle rate, depending on the available
subscription free grant. One continuously active replica costs about €25.27
per 30 days before applying the free grant. Release checks can briefly
overlap two replicas. [Container Apps billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)
