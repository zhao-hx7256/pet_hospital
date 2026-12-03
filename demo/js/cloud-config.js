/*
 * 云服务公开配置：来自 cloud service 的 activate 结果（publicConfig）。
 * 这两项本来就是给浏览器用的（publishableKey 不含任何权限，服务端会校验 Origin），
 * 不属于密钥；真正的 provider key 与环境 id 始终留在服务端。
 * 域名固定，因为发布时复用了同一个 applicationId，Origin 不会变。
 */
window.__CLOUD__ = {
    endpoint: 'https://pet-hospital-demo.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_cpdtw6s9apMsPHrPZ7PEg2_poOEs7bwEPU4sC1JhrOBpMDBpxOACIOK'
};
