// One schema for the API and the workers, defined in @revamp/db (REV-48)
export {
  EmailCampaign,
  type IEmailCampaignDocument,
  approveOutreachWithCampaign,
  revertOutreachApproval,
} from '@revamp/db';
