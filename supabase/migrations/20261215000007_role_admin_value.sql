-- New role names (own migration: an enum value must be committed before it is used).
-- admin      = الحساب الرئيسي (كل الصلاحيات)
-- owner      = مالك العربيات (يشوف عربياته وأرباحه فقط)
-- accountant = المحاسب (صلاحيات تتحدد له واحدة واحدة)
-- driver     = السائق (حسابه فقط)
alter type public.app_role add value if not exists 'admin' before 'owner';
