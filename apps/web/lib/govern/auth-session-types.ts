export type UserType = "admin" | "customer";

export type DpfSession = {
  user: {
    id: string;
    principalId?: string | null;
    email: string;
    type: UserType;
    // Admin fields
    platformRole: string | null;
    isSuperuser: boolean;
    // Customer fields
    accountId: string | null;
    accountName: string | null;
    contactId: string | null;
  };
};
