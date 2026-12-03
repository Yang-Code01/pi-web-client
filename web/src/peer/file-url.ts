/**
 * 取一个附件字节的地址（评审 #854-9）。
 *
 * `id` 是「图片 / 文件消息的消息 id」或「混合消息里那一件的 `fileId`」（D305 / D499）。
 * 缩略图、看图器、下载链接、复制图片都从这里拿：接口路径只写一遍，改名 / 加参数不用满仓 grep。
 */
export function peerFileUrl(id: string): string {
  return `/api/peer/file?id=${encodeURIComponent(id)}`;
}
