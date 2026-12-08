// Supabase 项目配置（publishable key 可以放在前端；绝对不要放 secret/service_role key）
export const SUPABASE_URL = 'https://ojzmsnfuueslyvoajacq.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_Cs77wMNoUkkVvIJh6IWgJg_KftaGNU3';

// 高德 Web端 (JS API) 的 Key 和安全密钥。这两个都是放前端的，
// 请在高德控制台把域名白名单限制为 mio-diary.github.io（本地调试可加 localhost）。
// 留空时地点搜索会退回 OpenStreetMap。
export const AMAP_JS_KEY = '3cab8196c02f15f474a1e06964b7a508';
export const AMAP_SECURITY_CODE = 'bb534cf274afa3de9b2bbec6432006da';
