-- 12 道判断题：题干原文照抄 PRD §4.2，一字不改。
-- 已存在则不动（题库一旦被用户改过题干，重启不许被种子覆盖）。
INSERT OR IGNORE INTO questions (id, law, seq, text, enabled, created_at, updated_at) VALUES
('L1-1','L1',1,'本周我把想养成的那件事，写在了每天都会看到的地方（便签、日历、待办清单）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L1-2','L1',2,'本周这件事有固定的时间和地点（比如「每天 7 点在客厅」），而不是「有空就做」',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L1-3','L1',3,'本周我工作/练习的位置上，只摆了当下要做的东西，其他都收走了',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L2-1','L2',1,'本周我把这件事和一件我喜欢的事绑在一起（比如做完才能听那个播客 / 喝那杯咖啡）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L2-2','L2',2,'本周我跟至少一个人说过我在做这件事（当面、群里、朋友圈都算）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L2-3','L2',3,'本周开始前，我做过一个固定的小动作（泡茶、戴耳机、清桌面）作为「要开始了」的信号',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L3-1','L3',1,'本周我做过一次「两分钟版本」——把这件事缩到两分钟内就能开始的规模',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L3-2','L3',2,'本周我提前把要用的东西准备好了（衣服拿出来、文件下载好、工具摆桌上）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L3-3','L3',3,'本周我关掉或移开了一个会打断我的东西（消息通知、短视频、走到就有人聊天的位置）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L4-1','L4',1,'本周做完之后，我做了记录或打了勾',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L4-2','L4',2,'本周做完一件难的事之后，我给了自己一个当场就能感觉到的小回报（不是「月底再说」）',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000),
('L4-3','L4',3,'本周我有一次没做到，但第二天就恢复了',1,CAST(strftime('%s','now') AS INTEGER)*1000,CAST(strftime('%s','now') AS INTEGER)*1000);

-- settings 默认值（SPEC §3.5 唯一真源）。已存在则不动。
INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES
('send_weekday','1',CAST(strftime('%s','now') AS INTEGER)*1000),
('send_time','08:00',CAST(strftime('%s','now') AS INTEGER)*1000),
('timezone','Asia/Shanghai',CAST(strftime('%s','now') AS INTEGER)*1000),
('recipients','',CAST(strftime('%s','now') AS INTEGER)*1000),
('from_name','Weekly Review',CAST(strftime('%s','now') AS INTEGER)*1000),
('smtp_host','smtp.163.com',CAST(strftime('%s','now') AS INTEGER)*1000),
('smtp_port','465',CAST(strftime('%s','now') AS INTEGER)*1000),
('smtp_secure','ssl',CAST(strftime('%s','now') AS INTEGER)*1000),
('smtp_user','',CAST(strftime('%s','now') AS INTEGER)*1000),
('smtp_pass','',CAST(strftime('%s','now') AS INTEGER)*1000),
('reminder_enabled','1',CAST(strftime('%s','now') AS INTEGER)*1000),
('reminder_weekday','3',CAST(strftime('%s','now') AS INTEGER)*1000),
('reminder_time','20:00',CAST(strftime('%s','now') AS INTEGER)*1000),
('link_ttl_days','7',CAST(strftime('%s','now') AS INTEGER)*1000),
('admin_password_hash','',CAST(strftime('%s','now') AS INTEGER)*1000),
('session_version','0',CAST(strftime('%s','now') AS INTEGER)*1000),
('auth_fail_count','0',CAST(strftime('%s','now') AS INTEGER)*1000),
('auth_lock_until','0',CAST(strftime('%s','now') AS INTEGER)*1000),
('backup_last_at','0',CAST(strftime('%s','now') AS INTEGER)*1000),
('backup_last_ok','0',CAST(strftime('%s','now') AS INTEGER)*1000),
('base_url','',CAST(strftime('%s','now') AS INTEGER)*1000);
