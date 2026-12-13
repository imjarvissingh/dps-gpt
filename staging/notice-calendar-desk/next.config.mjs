// next dev (React refresh) needs eval and inline styles; production keeps the strict policy.
const dev = process.env.NODE_ENV === 'development';
export default {
  poweredByHeader:false,
  async rewrites(){return [{source:'/',destination:'/desk.html'}]},
  async headers(){return [{source:'/:path*',headers:[
    {key:'X-Content-Type-Options',value:'nosniff'},
    {key:'X-Frame-Options',value:'DENY'},
    {key:'Referrer-Policy',value:'no-referrer'},
    {key:'X-Robots-Tag',value:'noindex, nofollow'},
    {key:'Content-Security-Policy',value:"default-src 'self'; script-src 'self'"+(dev?" 'unsafe-eval'":'')+"; style-src 'self'"+(dev?" 'unsafe-inline'":'')+"; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}
  ]}]}
};
