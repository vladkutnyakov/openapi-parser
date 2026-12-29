// @qapi {"id":"qapi.oauth","name":"OAuth 2.0 / OpenID Connect","version":"1.0.0","author":"Qapi","engines":{"qapi":"^1.0.0"},"permissions":["auth","app"]}
({
  inject: ['auth', 'app'],
  apply(ctx) {
    const ru = ctx.app.locale === 'ru';
    const field = (key, label, options = {}) => ({ key, label, ...options });
    const optional = { optional: true };
    const common = [
      field('issuer', 'OpenID Connect Issuer URL', optional),
      field('tokenUrl', 'Token URL', optional),
      field('clientId', 'Client ID'),
      field('scope', 'Scope', optional),
    ];
    function register(flow, name, fields) {
      ctx.auth.registerProvider({
        id: `oauth.${flow}`, name, fields,
        tokenFlow: flow,
        rules: [{ target: 'header', name: 'Authorization', value: 'Bearer {{token}}' }],
      });
    }
    register('pkce', 'OAuth 2.0 · Authorization Code + PKCE', [
      ...common,
      field('authorizationUrl', 'Authorization URL', optional),
      field('redirectUri', 'Redirect URI', { defaultValue: 'http://127.0.0.1:43821/callback' }),
    ]);
    register('client_credentials', 'OAuth 2.0 · Client Credentials', [
      ...common, field('clientSecret', 'Client Secret', { secret: true }),
    ]);
    register('login', ru ? 'Токен из запроса входа' : 'Token from login request', [
      field('loginUrl', 'Login URL'),
      field('loginBody', ru ? 'Тело запроса (JSON)' : 'Request body (JSON)', { secret: true }),
      field('tokenPath', 'Access token · JSON path', { defaultValue: 'access_token' }),
      field('expiresPath', 'Expires in · JSON path', optional),
      field('refreshUrl', 'Refresh URL', optional),
      field('refreshPath', 'Refresh token · JSON path', { defaultValue: 'refresh_token' }),
    ]);
  },
})
