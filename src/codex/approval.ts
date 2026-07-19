export type ApprovalDetails = {
  kind: string;
  summary: string;
  source: string;
  markdown: string;
  turnId?: string;
  reason?: string;
  cwd?: string;
  environment?: string;
  grantRoot?: string;
};

function codeBlock(value: string, language = ""): string {
  return `\`\`\`${language}\n${value.replaceAll("```", "` ` `")}\n\`\`\``;
}

function jsonSection(title: string, value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  return `## ${title}\n\n${codeBlock(JSON.stringify(value, null, 2), "json")}`;
}

export function approvalDetails(
  method: string,
  params: Record<string, unknown>,
  source: string,
): ApprovalDetails {
  const reason =
    typeof params.reason === "string" && params.reason.trim() ? params.reason : undefined;
  const cwd = typeof params.cwd === "string" ? params.cwd : undefined;
  const environment = typeof params.environmentId === "string" ? params.environmentId : undefined;
  const grantRoot = typeof params.grantRoot === "string" ? params.grantRoot : undefined;
  const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
  const sections: Array<string | undefined> = [];
  let kind = "Approval";
  let summary = "Approval required";

  if (method === "item/commandExecution/requestApproval") {
    kind = "Command";
    const command = typeof params.command === "string" ? params.command : undefined;
    summary = command || "Run a command";
    sections.push(
      "# Command Approval",
      command
        ? `Codex wants to run this command:\n\n${codeBlock(command, "shell")}`
        : "Codex wants to run a command.",
      jsonSection("Command Actions", params.commandActions),
      jsonSection("Additional Permissions", params.additionalPermissions),
      jsonSection("Network Context", params.networkApprovalContext),
      jsonSection("Proposed Command Policy", params.proposedExecpolicyAmendment),
      jsonSection("Proposed Network Policies", params.proposedNetworkPolicyAmendments),
    );
  } else if (method === "item/fileChange/requestApproval") {
    kind = "File changes";
    summary = grantRoot ? `Allow file changes under ${grantRoot}` : "Apply file changes";
    sections.push("# File Change Approval", "Codex wants to apply file changes.");
  } else if (method === "item/permissions/requestApproval") {
    kind = "Permissions";
    summary = "Allow additional permissions";
    sections.push(
      "# Permission Approval",
      "Codex requests additional permissions.",
      jsonSection("Requested Permissions", params.permissions),
    );
  }

  if (reason) sections.push(`## Reason\n\n${reason}`);
  if (cwd) sections.push(`## Working Directory\n\n${codeBlock(cwd)}`);
  if (grantRoot) sections.push(`## Requested Write Root\n\n${codeBlock(grantRoot)}`);

  return {
    kind,
    summary,
    source,
    markdown: sections.filter((section): section is string => Boolean(section)).join("\n\n"),
    turnId,
    reason,
    cwd,
    environment,
    grantRoot,
  };
}
