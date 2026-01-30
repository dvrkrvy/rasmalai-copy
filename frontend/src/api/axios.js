import axios from 'axios';
import API_BASE_URL from '../config';

const baseURL = (API_BASE_URL || 'http://localhost:5000').replace(/\/$/, '');

console.log('🔧 Creating axios instance with baseURL:', baseURL);

const api = axios.create({
  baseURL: baseURL,
  headers: {
    'Content-Type': 'application/json',
  },
});

if (!api.defaults.baseURL) {
  console.error('❌ WARNING: axios baseURL is not set!');
  api.defaults.baseURL = baseURL;
} else {
  console.log('✅ Axios baseURL verified:', api.defaults.baseURL);
}


api.interceptors.request.use(
  (config) => {
    console.log('API Request:', {
      method: config.method?.toUpperCase(),
      url: config.url,
      baseURL: config.baseURL,
      fullURL: `${config.baseURL}${config.url}`,
    });
    return config;
  },
  (error) => {
    console.error('API Request Error:', error);
    return Promise.reject(error);
  }
);

api.interceptors.response.use(
  (response) => {
    console.log('API Response:', {
      status: response.status,
      url: response.config.url,
      data: response.data,
    });
    return response;
  },
  (error) => {
    console.error('API Error:', {
      message: error.message,
      status: error.response?.status,
      statusText: error.response?.statusText,
      url: error.config?.url,
      baseURL: error.config?.baseURL,
      fullURL: error.config ? `${error.config.baseURL}${error.config.url}` : 'unknown',
      responseData: error.response?.data,
    });
    return Promise.reject(error);
  }
);

export default api;
