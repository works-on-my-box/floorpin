# Data Protection Addendum: DPA Details

DPA Details for the Bonterms Data Protection Addendum Version 2.0, Attachment Version (https://bonterms.com/standard/dpa-v2-attachment-version).

For the Forge apps Cold Read (for Confluence and Jira) and Floorpin (for Jira Service Management), offered on the Atlassian Marketplace. The Provider-Specific Terms of each app's listing incorporate the Bonterms Data Protection Addendum Version 2.0 (Attachment Version), including these DPA Details, into the Main Agreement identified below. Capitalized terms not defined here have the meanings given in the DPA.

## Key Terms

| | |
|---|---|
| Main Agreement | This DPA is incorporated into the Main Agreement between Customer and Provider identified below: the Bonterms Standard End User Agreement (Version 1.0) published by Atlassian at https://www.atlassian.com/licensing/marketplace/end-user-agreement-v1, together with the Provider-Specific Terms of the app's listing on the Atlassian Marketplace, which Customer and Provider agree to upon Customer's first entry into an Order for the app (Section 1.2 of that agreement). |
| DPA Effective Date | The Effective Date of the Main Agreement. |
| Subprocessor List | See "Subprocessor List" below. |
| Designated EU Governing Law | Ireland |
| Designated EU Member State | Ireland |

## Processing Details

### Subject Matter and Details of Processing

**Customer/ 'Data Exporter' Details**

| | |
|---|---|
| Name | The party placing the Order for the app (the "Customer" under the Main Agreement). |
| Contact details for data protection | The contact details given in Customer's Order or given by Customer to Provider. |
| Main address | The address given in Customer's Order. |
| Customer activities | Use of the app with Customer's Atlassian cloud site. |
| Role | Controller |

**Provider/ 'Data Importer' Details**

| | |
|---|---|
| Name | Oleg Naryzhnykh |
| Contact details for data protection | support@treadlehq.com |
| Main address | The address in Provider's partner profile on the Atlassian Marketplace: https://marketplace.atlassian.com/vendors/693858223/ |
| Provider activities | Provision of the Forge apps Cold Read and Floorpin, which run on Atlassian's Forge platform. |
| Role | Processor |

**Details of Processing**

Categories of Data Subjects:
The following, as applicable under the circumstances:

- [x] Customer's customers (Floorpin: tenants and other people who report requests in Customer's customer portal)
- [ ] Customer's prospective customers
- [x] Customer's business contacts (Floorpin: members of the organizations of the firms that requests are sent to)
- [x] Users
- [x] Employees, other personnel and job candidates
- [x] Other: people named in the text of Confluence pages, Jira issues, requests and comments that the app reads

Categories of Customer Personal Data:
The following, as applicable under the circumstances:

- [ ] Contact information
- [ ] Account information
- [ ] Demographic information
- [ ] Professional information
- [ ] Transaction information
- [x] Communications information (comments on Jira issues and requests)
- [x] User generated content (the text of pages, issues and requests, and the questions, answers, quotes, notes and reasons that the app keeps; this text can include names)
- [x] Unique identifiers (Atlassian account IDs, which the app passes to Jira or compares and does not store)
- [ ] Other

Sensitive or Special Categories of Personal Data:

- [ ] Yes, sensitive or special categories of Personal Data
- [x] None/Not Applicable

| | |
|---|---|
| Frequency of transfer | Continuous |
| Nature of the Processing | Processing operations required to provide the Service in accordance with the Main Agreement. |
| Purpose of the Processing | To provide the Service and carry out Customer Instructions. |
| Duration of Processing / retention period | Concurrent with the term of the Main Agreement and thereafter pursuant to Section 8 (Data Return or Deletion) of the DPA. |
| Transfers to Subprocessors | As described in the Subprocessor List for the purposes described therein. |
| Competent EU Supervisory Authority | If the EU SCCs apply, the competent supervisory authority is determined in accordance with Clause 13 of the EU SCCs. |

What each app reads, stores, writes and sends, and how the data is removed, is described in its privacy policy:

- Cold Read: https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md — sections [What the app reads](https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md#what-the-app-reads), [What the app creates](https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md#what-the-app-creates), [What the app stores](https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md#what-the-app-stores), [What leaves the site](https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md#what-leaves-the-site) and [How to remove the data](https://github.com/works-on-my-box/cold-read/blob/master/PRIVACY.md#how-to-remove-the-data). In short: the Confluence page being checked and, for a warm read, the Jira issues (with their comments) and pages it links to; the questions, answers, quotes and notes of each run. The page owner's account ID is passed to Jira to assign an issue and is not kept. "Run cold read" sends the page text, the questions and answers and, for a warm read, the text of the linked issues and pages to Forge LLMs.
- Floorpin: https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md — sections [What the app reads](https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md#what-the-app-reads), [What the app stores](https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md#what-the-app-stores), [What the app writes to your site](https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md#what-the-app-writes-to-your-site), [What leaves the site](https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md#what-leaves-the-site) and [How to remove the data](https://github.com/works-on-my-box/floorpin/blob/main/PRIVACY.md#how-to-remove-the-data). In short: the requests of the service project (key, summary, description, status, organizations, latest comments) and the floor plan images; the quotes from requests and the reasons of returns that the app keeps with the requests. The account IDs of the members of the firms' organizations are compared and not kept; the account ID of a person who uses "View as" is passed to Jira and not kept. A check by the model sends the titles and the first 600 characters of the descriptions of requests to Forge LLMs.

### Security Measures

Technical and Organizational Measures:

1. Both apps run only on Atlassian's Forge platform and have no servers of their own. Their manifests declare no external hosts.
2. The apps keep Customer Personal Data only in Customer's Atlassian site, in the Forge hosted storage of the installation and in the Forge app logs (see 6), and send it only to Forge LLMs for model calls. Cold Read also returns it to Rovo and to the MCP clients that people on Customer's site connect with their own Atlassian sign-in. Each app's privacy policy describes what goes where.
3. The apps do not store Atlassian account IDs, names or email addresses of people.
4. Cold Read reads Confluence and Jira as the person using the app, so it reads only what that person can see. Floorpin shows a firm's jobs in the customer portal only to the members of that firm's organization.
5. A model call gets only the fields that the app's privacy policy lists. Floorpin does not send the plan images, the positions of the pins, or the reporters, comments, attachments or organizations of requests.
6. In production, the apps do not write the text of pages, requests or model replies to the app logs. Forge shows the app logs to the app developer in the Atlassian developer console, unless a site admin turns off log access for the app.
7. When the app is uninstalled, Atlassian soft-deletes the Forge hosted storage of the installation, keeps it for its retention period and then deletes it.

## Additional Terms

The following additions to or modifications of the Bonterms Data Protection Addendum (including any Exhibits) are agreed by the parties and control in the event of any conflicts:

None.

## Subprocessor List

| Subprocessor | Function | Location |
|---|---|---|
| Atlassian Pty Ltd | Forge platform: runs the apps' functions and keeps the Forge hosted storage of each installation and the app logs. Forge LLMs: model calls of "Run cold read" (Cold Read) and of the suggestions from the model (Floorpin). | Forge hosted storage is data residency-enabled: https://developer.atlassian.com/platform/forge/data-residency/. Forge LLMs: Atlassian staff said on the Atlassian developer community on 20 November 2026 that all Forge LLM inference is in the US. Atlassian's own sub-processors: https://www.atlassian.com/legal/sub-processors |

The apps share Customer Personal Data with no other third party.

Subprocessor List last updated: 30 November 2026.
