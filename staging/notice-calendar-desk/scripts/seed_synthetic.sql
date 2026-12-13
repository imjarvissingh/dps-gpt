-- Fictional departments and accounts for the disposable database only. Never run against a real one.
insert into dps_ops.departments(id, slug, name) values
 ('d0000000-0000-4000-8000-000000000001','maintenance','Maintenance (fictional)'),
 ('d0000000-0000-4000-8000-000000000002','academics','Academics (fictional)'),
 ('d0000000-0000-4000-8000-000000000003','office','Front Office (fictional)');
insert into dps_ops.memberships(uid, department_id, role, display_name) values
 ('a0000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-000000000001','non_teaching','Sample Maintenance Staff'),
 ('a0000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-000000000002','teacher','Sample Teacher'),
 ('a0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000001','administrator','Sample Administrator'),
 ('a0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-000000000003','administrator','Sample Administrator'),
 ('a0000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-000000000001','vice_principal','Sample Vice Principal'),
 ('a0000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-000000000002','vice_principal','Sample Vice Principal'),
 ('a0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-000000000001','principal','Sample Principal'),
 ('a0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-000000000002','principal','Sample Principal'),
 ('a0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-000000000003','principal','Sample Principal');
-- a0…06 (nomember@example.test) intentionally has no membership.
