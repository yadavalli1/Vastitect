import type { Workspace } from "@vastitecture/core";
import { SampleBuilder, group } from "./builder";

/**
 * Government: a regional government's digital public services. Residents and businesses sign in once
 * with a government digital identity, agencies share base registers through a data exchange layer
 * ("tell us once"), and a benefits mainframe is being replaced by a case management platform with
 * eligibility rules written as code. All names are fictional.
 */
export function buildGovernment(): Workspace {
  const b = new SampleBuilder("Sample: Westmark Regional Government (digital public services)");

  const resident = b.person("Resident", "Applies for support, permits and records, online or with help.");
  const business = b.person("Business Owner", "Registers a business and applies for licences and permits.");
  const caseworker = b.person("Caseworker", "Checks applications, decides the hard cases and handles appeals.");
  const inspector = b.person("Inspector", "Inspects premises and building work before a permit or licence is granted.");

  const portal = b.system("Westmark.gov Portal", "One front door for every service: guidance, online forms, applications and messages.", {
    owner: "Digital Service", tags: ["customer-facing"], phase: "active", dates: { active: "2021-03-01" },
    criticality: "Mission critical", technicalFit: "Excellent", functionalFit: "Adequate", annualCost: 820000, monthlyCost: 68000, data: "confidential",
  });
  const identity = b.system("WestID Digital Identity", "Single sign-in for residents, businesses and staff, with identity proofing at several assurance levels.", {
    owner: "Digital Service", tags: ["shared-platform", "tier-1"], phase: "active", dates: { active: "2020-06-01" },
    criticality: "Mission critical", technicalFit: "Excellent", functionalFit: "Excellent", annualCost: 1100000, monthlyCost: 92000, data: "restricted",
    props: { domainClassification: "Supporting", businessModel: "Compliance", evolution: "Custom built", purpose: "Prove who someone is once, and let every service trust it." },
  });
  const xroad = b.system("Data Exchange Layer", "Signed, logged queries between agencies, so residents are not asked for data the government already holds.", {
    owner: "Chief Data Office", tags: ["shared-platform", "tier-1"], phase: "active", dates: { active: "2022-01-01" },
    criticality: "Mission critical", technicalFit: "Excellent", functionalFit: "Adequate", annualCost: 640000, monthlyCost: 53000, data: "restricted",
  });
  const population = b.system("Population Register", "Base register of residents: names, addresses, births, deaths and family links.", {
    owner: "Registrar General", tags: ["system-of-record", "base-register"], phase: "active",
    criticality: "Mission critical", technicalFit: "Adequate", functionalFit: "Excellent", annualCost: 760000, monthlyCost: 63000, data: "restricted",
  });
  const bizRegister = b.system("Business Register", "Base register of companies, sole traders and charities, with their officers.", {
    owner: "Registrar General", tags: ["system-of-record", "base-register"], phase: "active",
    criticality: "Business critical", technicalFit: "Adequate", functionalFit: "Adequate", annualCost: 380000, monthlyCost: 32000, data: "confidential",
  });
  const legacyBenefits = b.system("Benefits Mainframe (legacy)", "Claims, eligibility and payments for every benefit, in COBOL with overnight batch.", {
    owner: "Social Support", tags: ["legacy", "system-of-record"], phase: "phaseOut", dates: { active: "1989-09-01", phaseOut: "2025-07-01", endOfLife: "2028-03-31" },
    criticality: "Mission critical", technicalFit: "Unreasonable", functionalFit: "Insufficient", annualCost: 3400000, monthlyCost: 283000, data: "restricted", admPhase: "F: Migration Planning",
  });
  const benefits = b.system("Benefits Platform", "Case management for benefits, moving one benefit at a time off the mainframe.", {
    owner: "Social Support", tags: ["system-of-record", "tier-1"], phase: "phaseIn", dates: { plan: "2024-04-01", phaseIn: "2025-07-01", active: "2027-04-01" },
    criticality: "Mission critical", technicalFit: "Excellent", functionalFit: "Adequate", annualCost: 1900000, monthlyCost: 158000, data: "restricted", admPhase: "E: Opportunities and Solutions",
    props: {
      domainClassification: "Core", businessModel: "Public value", evolution: "Custom built", purpose: "Get the right support to people quickly, and explain every decision.",
      ubiquitousLanguage: "Claimant: the person applying.\nEntitlement: what the law says a claimant should get.\nAward: the decision and amount paid.\nMandatory reconsideration: a review asked for before an appeal.",
    },
  });
  const permits = b.system("Permits & Licensing", "Building permits, trading licences and inspections.", {
    owner: "Planning & Regulation", phase: "active", dates: { active: "2019-11-01" },
    criticality: "Business critical", technicalFit: "Adequate", functionalFit: "Insufficient", annualCost: 520000, monthlyCost: 43000, data: "confidential",
  });
  const notify = b.system("Notifications Service", "Email, text message and letter sending for every service.", {
    owner: "Digital Service", tags: ["shared-platform"], phase: "active", criticality: "Business critical", technicalFit: "Excellent", annualCost: 210000, monthlyCost: 17500, data: "confidential",
  });
  const payments = b.system("Government Payments", "Takes card payments for fees and pays awards by bank transfer.", {
    owner: "Treasury", tags: ["shared-platform"], phase: "active", criticality: "Mission critical", technicalFit: "Adequate", annualCost: 450000, monthlyCost: 37500, data: "confidential",
  });
  const records = b.system("Records & Archives", "Keeps case files for their retention period, then archives or destroys them.", {
    owner: "Information Governance", tags: ["regulatory"], phase: "active", criticality: "Business operational", technicalFit: "Insufficient", functionalFit: "Adequate", annualCost: 260000, monthlyCost: 22000, data: "restricted",
  });
  const openData = b.system("Open Data Portal", "Publishes anonymised statistics and registers as open data.", {
    owner: "Chief Data Office", tags: ["customer-facing"], phase: "active", criticality: "Administrative", technicalFit: "Adequate", annualCost: 90000, monthlyCost: 7500, data: "public",
  });
  const taxAgency = b.system("Revenue Agency", "National tax authority; confirms income for means-tested support.", { external: true, phase: "active", criticality: "Business critical", data: "restricted" });
  const bank = b.system("Payment Bank", "The government's bank, which settles payments to residents.", { external: true, phase: "active", criticality: "Mission critical", data: "confidential" });

  const applyUi = b.container(benefits, "Apply Service", "Online application that pre-fills what the government already knows.", "TypeScript, React");
  const rules = b.container(benefits, "Eligibility Rules", "Entitlement rules written as code from the legislation, versioned and tested.", "Python rules engine");
  const workbench = b.container(benefits, "Caseworker Workbench", "Work queues, evidence, decisions and appeals.", "Java, Angular");
  const awards = b.container(benefits, "Awards & Payments", "Calculates awards and sends payment instructions.", "Java");
  const caseDb = b.container(benefits, "Case DB", "Claims, evidence, decisions and the audit trail.", "PostgreSQL", { kind: "Database", data: "restricted" });
  const events = b.container(benefits, "Case Events", "Claim events for the migration bridge, records and statistics.", "Kafka", { kind: "Queue", data: "restricted" });

  b.rel("c4:Uses", resident, portal, "Finds services and applies through", "HTTPS");
  b.rel("c4:Uses", business, portal, "Registers and applies for licences through", "HTTPS");
  b.rel("c4:Uses", portal, identity, "Signs people in with", "OpenID Connect");
  b.rel("c4:Uses", portal, permits, "Submits permit applications to", "REST");
  b.rel("c4:Uses", portal, payments, "Takes fees with", "REST");
  b.rel("c4:Uses", portal, applyUi, "Starts benefit applications in", "HTTPS");
  b.rel("c4:Uses", inspector, permits, "Records inspections in", "Mobile app");
  b.rel("c4:Uses", permits, xroad, "Looks up businesses through", "Signed SOAP/REST");
  b.rel("c4:Uses", benefits, xroad, "Pre-fills and checks claims through", "Signed REST");
  b.rel("c4:Uses", permits, notify, "Sends decisions with", "REST");
  b.rel("c4:Uses", applyUi, rules, "Checks likely entitlement with", "JSON/HTTPS");
  b.rel("c4:Uses", applyUi, xroad, "Pre-fills address and income through", "Signed REST");
  b.rel("c4:Uses", applyUi, caseDb, "Saves applications in", "SQL");
  b.rel("c4:Uses", caseworker, workbench, "Decides claims in", "HTTPS");
  b.rel("c4:Uses", caseworker, identity, "Signs in with", "OpenID Connect");
  b.rel("c4:Uses", workbench, rules, "Explains decisions with", "JSON/HTTPS");
  b.rel("c4:Uses", workbench, caseDb, "Reads and writes cases in", "SQL");
  b.rel("c4:Uses", workbench, awards, "Approves awards in");
  b.rel("c4:Uses", awards, payments, "Sends payment instructions to", "ISO 20022");
  b.rel("c4:Uses", awards, notify, "Sends award letters with", "REST");
  b.rel("c4:Uses", workbench, events, "Publishes claim events to", "Kafka");
  b.rel("c4:Uses", events, legacyBenefits, "Keeps legacy claims in step through", "Batch bridge");
  b.rel("c4:Uses", events, records, "Files case records in", "Events");
  b.rel("c4:Uses", events, openData, "Feeds anonymised statistics to", "Nightly export");
  b.rel("c4:Uses", xroad, population, "Answers address and family queries from", "Signed REST");
  b.rel("c4:Uses", xroad, bizRegister, "Answers business queries from", "Signed REST");
  b.rel("c4:Uses", xroad, taxAgency, "Asks for confirmed income from", "Signed REST");
  b.rel("c4:Uses", legacyBenefits, payments, "Sends payment files to", "Batch");
  b.rel("c4:Uses", legacyBenefits, population, "Copies addresses from", "Nightly file");
  b.rel("c4:Uses", payments, bank, "Settles payments with", "ISO 20022");
  b.rel("c4:Uses", population, openData, "Publishes population statistics to", "Monthly export");

  // ArchiMate
  const engage = b.capability("Resident Engagement", "Help people find and use services.", undefined, "Adequate");
  const online = b.capability("Online Services", "Apply, pay and track online.", engage, "Adequate", 820000);
  const assisted = b.capability("Assisted Digital Support", "Help people who cannot use online services.", engage, "Insufficient");
  const idReg = b.capability("Identity & Registers", "Know who residents and businesses are.", undefined, "Excellent");
  const idCap = b.capability("Identity Assurance", "Prove identity once, to a known level.", idReg, "Excellent", 1100000);
  const regCap = b.capability("Base Register Management", "Keep the authoritative registers correct.", idReg, "Adequate", 1140000);
  const sharing = b.capability("Data Sharing", "Share register data between agencies, lawfully and logged.", idReg, "Adequate", 640000);
  const support = b.capability("Social Support", "Pay benefits to the people entitled to them.", undefined, "Insufficient");
  const eligibility = b.capability("Eligibility Assessment", "Decide entitlement from the law and the evidence.", support, "Insufficient", 3400000);
  const caseMgmt = b.capability("Case Management", "Work, decide and review cases.", support, "Adequate", 1900000);
  const payCap = b.capability("Benefit Payments", "Pay awards on time.", support, "Adequate", 450000);
  const regulation = b.capability("Licensing & Regulation", "Grant permits and licences and inspect.", undefined, "Insufficient");
  const permitCap = b.capability("Permit Applications", "Take and decide permit applications.", regulation, "Insufficient", 520000);
  const inspections = b.capability("Inspections", "Plan and record inspections.", regulation, "Adequate");
  const infoMgmt = b.capability("Information Management", "Keep, publish and dispose of information lawfully.", undefined, "Adequate");
  const recordsCap = b.capability("Records Management", "Retention, archiving and disposal.", infoMgmt, "Insufficient", 260000);
  const openCap = b.capability("Open Data Publishing", "Publish data people can reuse.", infoMgmt, "Adequate", 90000);
  for (const [s, c] of [[portal, online], [identity, idCap], [population, regCap], [bizRegister, regCap], [xroad, sharing], [legacyBenefits, eligibility], [rules, eligibility], [workbench, caseMgmt], [awards, payCap], [payments, payCap], [permits, permitCap], [permits, inspections], [records, recordsCap], [openData, openCap]] as const) b.rel("archimate:Realization", s, c);

  const vs = b.el("archimate:ValueStream", "Having a baby (life event)", "Everything a new parent needs from government, asked for once.");
  const s1 = b.el("archimate:ValueStream", "Register the birth", "The birth is recorded in the population register.");
  const s2 = b.el("archimate:ValueStream", "Tell us once", "Agencies that need to know are told, with consent.");
  const s3 = b.el("archimate:ValueStream", "Check entitlement", "Child support is assessed from data already held.");
  const s4 = b.el("archimate:ValueStream", "Receive support", "The award is decided, explained and paid.");
  for (const s of [s1, s2, s3, s4]) b.rel("archimate:Composition", vs, s);
  b.chain("archimate:Flow", s1, s2, s3, s4);
  b.rel("archimate:Serving", regCap, s1);
  b.rel("archimate:Serving", sharing, s2);
  b.rel("archimate:Serving", eligibility, s3);
  b.rel("archimate:Serving", payCap, s4);

  const dataProtection = b.el("archimate:Driver", "Data protection law", "Personal data is used lawfully, for a stated purpose, and no more than needed.");
  const accessibility = b.el("archimate:Driver", "Digital accessibility regulations", "Public sector websites and apps must be accessible to everyone.");
  const onceOnly = b.el("archimate:Driver", "Once-only principle", "Government policy: do not ask people for information it already holds.");
  const recordsLaw = b.el("archimate:Driver", "Public records law", "Records are kept for set periods, then archived or destroyed.");
  const goalDigital = b.el("archimate:Goal", "80% of applications made online", "Most people choose the online service because it is easier.");
  const reqOnce = b.el("archimate:Requirement", "Ask for each fact only once", "Pre-fill from base registers through the data exchange layer.");
  const reqAccess = b.el("archimate:Requirement", "Meet WCAG 2.2 AA", "Every public service is tested with assistive technology.");
  const reqExplain = b.el("archimate:Requirement", "Explain every automated decision", "Each decision names the rule and evidence it used, and can be reviewed by a person.");
  const reqLog = b.el("archimate:Requirement", "Log every data query", "Residents can see which agency looked at their data and why.");
  const reqRetain = b.el("archimate:Requirement", "Retain case files for seven years", "Then archive or destroy them on schedule.");
  b.rel("archimate:Influence", onceOnly, reqOnce);
  b.rel("archimate:Influence", onceOnly, goalDigital);
  b.rel("archimate:Influence", accessibility, reqAccess);
  b.rel("archimate:Influence", dataProtection, reqExplain);
  b.rel("archimate:Influence", dataProtection, reqLog);
  b.rel("archimate:Influence", recordsLaw, reqRetain);
  b.rel("archimate:Realization", xroad, reqOnce);
  b.rel("archimate:Realization", xroad, reqLog);
  b.rel("archimate:Realization", portal, reqAccess);
  b.rel("archimate:Realization", portal, goalDigital);
  b.rel("archimate:Realization", rules, reqExplain);
  b.rel("archimate:Realization", records, reqRetain);

  // DDD
  const domain = b.el("ddd:Domain", "Public Services", "Services the regional government provides to residents and businesses.");
  const sdSupport = b.el("ddd:Subdomain", "Social Support (subdomain)", "Benefits are where the government spends most and where errors hurt most.", { parent: domain.id, properties: { subdomainType: "Core" } });
  const sdLicensing = b.el("ddd:Subdomain", "Licensing (subdomain)", "Permits and licences for building and trading.", { parent: domain.id, properties: { subdomainType: "Supporting" } });
  const sdIdentity = b.el("ddd:Subdomain", "Identity & Registers (subdomain)", "Who people and businesses are.", { parent: domain.id, properties: { subdomainType: "Supporting" } });
  b.el("ddd:Subdomain", "Notifications (subdomain)", "Sending messages and letters.", { parent: domain.id, properties: { subdomainType: "Generic" } });
  const teamBenefits = b.el("ddd:Team", "Team Benefits", "Owns the Benefits Platform: product manager, policy expert, developers, designers.");
  const teamPlatform = b.el("ddd:Team", "Team Digital Platforms", "Owns WestID, the portal and the Notifications Service.");
  const teamRegisters = b.el("ddd:Team", "Team Registers", "Owns the population and business registers.");
  b.rel("ddd:Implements", benefits, sdSupport);
  b.rel("ddd:Implements", permits, sdLicensing);
  b.rel("ddd:Implements", population, sdIdentity);
  b.rel("ddd:Implements", identity, sdIdentity);
  b.rel("ddd:Owns", teamBenefits, benefits);
  b.rel("ddd:Owns", teamPlatform, identity);
  b.rel("ddd:Owns", teamPlatform, portal);
  b.rel("ddd:Owns", teamRegisters, population);
  b.rel("ddd:OpenHostService", xroad, benefits, "register queries");
  b.rel("ddd:OpenHostService", xroad, permits, "register queries");
  b.rel("ddd:PublishedLanguage", population, xroad, "person and address schema");
  b.rel("ddd:CustomerSupplier", identity, portal, "sign-in");
  b.rel("ddd:Conformist", taxAgency, xroad, "income data");
  b.rel("ddd:AnticorruptionLayer", legacyBenefits, benefits, "legacy claims").properties.downstreamRoles = "ACL";
  b.rel("ddd:Conformist", notify, benefits);

  const st = (type: string, name: string, description: string) => b.el(type, name, description, { parent: benefits.id });
  const cApply = st("ddd:Command", "Submit application", "The resident sends a pre-filled application.");
  const aClaim = st("ddd:Aggregate", "Benefit claim", "Keeps a claim's evidence, decision and award consistent.");
  const eSubmitted = st("ddd:DomainEvent", "Application submitted", "A complete application was received.");
  const pAssess = st("ddd:Policy", "Assess automatically when evidence is confirmed", "Clear cases are decided by the rules; others go to a caseworker.");
  const eDecided = st("ddd:DomainEvent", "Entitlement decided", "The rules or a caseworker decided the claim, with reasons.");
  const cAward = st("ddd:Command", "Make award", "Set the amount and the payment schedule.");
  const eAwarded = st("ddd:DomainEvent", "Award made", "The first payment is scheduled and the letter sent.");
  const rStatus = st("ddd:ReadModel", "Claim status", "What the resident sees in their account.");
  b.chain("ddd:Triggers", cApply, aClaim, eSubmitted, pAssess, eDecided, cAward, eAwarded, rStatus);

  // TOGAF
  const abbId = b.el("togaf:ArchitectureBuildingBlock", "Digital identity and access", "Sign-in, identity proofing and authorisation shared by every service.", { properties: { admPhase: "C: Information Systems Architectures" } });
  const sbbId = b.el("togaf:SolutionBuildingBlock", "WestID OpenID Connect federation", "One identity provider; each service is a relying party.", { properties: { admPhase: "E: Opportunities and Solutions" } });
  const abbCase = b.el("togaf:ArchitectureBuildingBlock", "Case management", "Applications, evidence, decisions and reviews for any service.", { properties: { admPhase: "B: Business Architecture" } });
  const sbbCase = b.el("togaf:SolutionBuildingBlock", "Benefits case platform with rules as code", "Built once for benefits, reusable for permits.", { properties: { admPhase: "E: Opportunities and Solutions" } });
  b.rel("togaf:Realizes", sbbId, abbId);
  b.rel("togaf:Realizes", sbbCase, abbCase);
  b.rel("togaf:Uses", sbbId, identity);
  b.rel("togaf:Uses", sbbCase, benefits);

  // views
  const app_ = { admPhase: "C: Information Systems Architectures", architectureDomain: "Application" };
  b.rows("c4", "c4:landscape", "Government landscape", [[resident, business, caseworker, inspector], [portal, identity, permits, benefits, legacyBenefits], [xroad, notify, payments, records, openData], [population, bizRegister, taxAgency, bank]], { properties: app_ });
  b.rows("c4", "c4:container", "Benefits Platform – containers", [[resident, caseworker], [portal, group(benefits, [applyUi, rules, workbench], [caseDb, awards, events])], [identity, xroad, payments, notify, legacyBenefits, records]], { subject: benefits.id, properties: app_ });
  b.rows("c4", "c4:context", "Data Exchange Layer – context", [[benefits, permits], [xroad], [population, bizRegister, taxAgency]], { subject: xroad.id });
  b.rows("archimate", "archimate:capability-map", "Capability map", [[group(engage, [online, assisted]), group(idReg, [idCap, regCap, sharing]), group(support, [eligibility, caseMgmt, payCap])], [group(regulation, [permitCap, inspections]), group(infoMgmt, [recordsCap, openCap])]], { properties: { admPhase: "B: Business Architecture", architectureDomain: "Business" } });
  b.rows("archimate", "archimate:value-stream", "Having a baby (value stream)", [[group(vs, [s1, s2, s3, s4])], [regCap, sharing, eligibility, payCap]], { properties: { architectureDomain: "Business" } });
  b.rows("archimate", "archimate:motivation", "Law, policy and goals", [[dataProtection, accessibility, onceOnly, recordsLaw], [reqExplain, reqLog, reqAccess, reqOnce, goalDigital, reqRetain]], { properties: { admPhase: "Requirements Management" } });
  b.rows("archimate", "archimate:requirements-realization", "How requirements are met", [[reqExplain, reqLog, reqOnce, reqAccess, goalDigital, reqRetain], [rules, xroad, portal, records]], { properties: { admPhase: "Requirements Management" } });
  b.rows("ddd", "ddd:context-map", "Context map", [[teamPlatform, teamBenefits, teamRegisters], [identity, portal, benefits, legacyBenefits, notify], [xroad, permits, population, taxAgency]], { properties: { architectureDomain: "Business" } });
  b.rows("ddd", "ddd:event-storming", "Apply for support (event storm)", [[cApply, aClaim, eSubmitted, pAssess], [eDecided, cAward, eAwarded, rStatus]]);
  b.canvas("Benefits – Bounded Context Canvas", benefits);
  b.rows("togaf", "togaf:building-blocks", "Shared building blocks", [[abbId, abbCase], [sbbId, sbbCase], [identity, benefits]], { properties: { admPhase: "E: Opportunities and Solutions" } });

  b.adr("0001", "Replace the benefits mainframe one benefit at a time", "accepted", "2024-04-15", [legacyBenefits, benefits, events], "## Context\n\nThe benefits mainframe runs on skills that are retiring, takes months to implement a change in the law and leaves vendor support in 2028.\n\n## Decision\n\nBuild a case management platform and move benefits across one at a time, starting with the smallest. A bridge keeps the mainframe in step until each benefit has moved.\n\n## Consequences\n\nTwo systems run side by side for three years. Payments go through the shared payments service from both.");
  b.adr("0002", "Write eligibility rules as code, published openly", "accepted", "2024-10-01", [rules, workbench], "## Context\n\nEntitlement rules live in mainframe code and caseworker guidance, and the two disagree. Residents cannot tell why they were refused.\n\n## Decision\n\nWrite each benefit's rules as code from the legislation, with tests written with policy experts. Publish the rules so anyone can check their entitlement.\n\n## Consequences\n\nEvery decision names the rule that made it. A change in the law is a reviewed code change.");
  b.adr("0003", "Share register data only through the data exchange layer", "proposed", "2026-05-12", [xroad, population, legacyBenefits], "## Context\n\nThe mainframe copies the population register every night, and the copy is often days out of date.\n\n## Decision\n\nNew services query the base registers through the data exchange layer, which signs and logs every query. No new copies of the registers.\n\n## Consequences\n\nResidents can see who looked at their data. The nightly copy stops when the mainframe goes.");
  b.ws.rules = [
    { id: "systems-have-owners", description: "Every system has an accountable owner and a lifecycle.", severity: "warning", match: { type: "c4:SoftwareSystem", tag: ["system-of-record", "shared-platform"] }, require: ["owner", "lifecycle"] },
    { id: "no-new-legacy-dependencies", description: "Nothing new may depend on the benefits mainframe.", severity: "info", forbid: { to: { tag: "legacy" }, from: { lifecycle: ["plan", "phaseIn"] } } },
    { id: "registers-through-exchange", description: "Base registers are read only through the data exchange layer.", severity: "info", forbid: { to: { tag: "base-register" }, from: { tag: "legacy" } } },
  ];
  b.ws.savedFilters = [{ name: "Shared platforms", query: "tag:shared-platform", types: [] }, { name: "Phasing out", query: "phase:phaseout", types: [] }];
  return b.ws;
}
